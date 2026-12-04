"""One shared selling flow, with an atomic stock-deducting Real Sale."""
import hashlib
from decimal import Decimal
from sqlalchemy import text
from fastapi import HTTPException
from app.wholesale.models.warehouse_sale import WarehouseSale
from app.wholesale.models.master_data import WholesaleProduct, WholesaleCustomer
from app.wholesale.models.entities import WholesaleUnit
from app.wholesale.services.master_data import product_for_stock_code, canonical_stock_code
from app.wholesale.services.colors import color_qty_pairs, color_qty_problem, validate_color_name
from app.wholesale.services.orders import create_order, allocate_order_line
from app.wholesale.schemas.orders import OrderIn, OrderLineIn
from app.wholesale.schemas.inventory import DeliveryBatchIn, DeliveryBatchLineIn
from app.wholesale.services.inventory import _lock_stock_codes, _free_delivery_colors, create_delivery_batch

LOCATION = 'Regional Warehouse (Original)'

def prepare(db, branch_id, payload):
    customer = db.get(WholesaleCustomer, payload.customer_id)
    if customer is None or not customer.active:
        raise HTTPException(422, 'Select an active customer')
    lines = []; seen = set(); total = Decimal('0'); display = []
    for item in payload.lines:
        product = product_for_stock_code(db, item.stock_code)
        if product is None or not product.active:
            raise HTTPException(422, f'{item.stock_code}: select an active product')
        code = canonical_stock_code(db, product.stock_code)
        if code in seen:
            raise HTTPException(422, 'Add each product once; edit its quantity instead of adding duplicate lines')
        seen.add(code)
        color = validate_color_name(item.color)
        suffix = {'pair':'p','set':'s','dozen':'d'}[item.unit.value]
        breakdown = f'{color}{item.quantity}{suffix}'
        problem = color_qty_problem(breakdown)
        if problem: raise HTTPException(422, problem)
        conversions = product.default_unit_conversions or {'pair':1,'set':6,'dozen':12}
        pairs = color_qty_pairs(breakdown, item.unit, conversions)
        price = item.price_per_pair
        amount = price * pairs
        total += amount
        lines.append(OrderLineIn(stock_code=code, description=product.description, product_group=product.product_group.value,
            inventory_groups=product.product_groups or [], color_breakdown=breakdown, unit=item.unit,
            unit_conversions=conversions, selling_price=float(price)))
        display.append(dict(stock_code=code, description=product.description, color=color,
            quantity=item.quantity, unit=item.unit.value, quantity_pairs=pairs,
            price_per_pair=str(price), price_per_unit=str(price * Decimal(pairs) / item.quantity), total=str(amount)))
    order = OrderIn(customer_id=customer.id, customer_name=customer.name, customer_phone=customer.phone,
        customer_address=customer.address, order_date=payload.sold_on, lines=lines)
    return order, dict(selling_type=payload.selling_type, customer_name=customer.name, location=LOCATION,
        sold_on=payload.sold_on.isoformat(), lines=display, total=str(total), payment_recorded=False)

def check_stock(db, branch_id, lines):
    from app.wholesale.services.colors import color_qty_pairs_by_color
    for line in lines:
        free = _free_delivery_colors(db, branch_id, line.stock_code, LOCATION)
        for color, qty in color_qty_pairs_by_color(line.color_breakdown, line.unit, line.unit_conversions).items():
            if qty > free.get(color, 0):
                raise HTTPException(422, f'{line.stock_code}: only {max(0,free.get(color,0))} unreserved pairs of {color} are available in {LOCATION}')

def preview(db, branch_id, payload):
    order, result = prepare(db, branch_id, payload)
    if payload.selling_type == 'real_sale': check_stock(db, branch_id, order.lines)
    return result

def confirm(db, branch_id, user_id, payload):
    key = str(payload.request_id)
    digest = hashlib.sha256(payload.model_dump_json().encode()).hexdigest()
    # A request-level lock makes retries wait for the original transaction's outcome.
    if db.get_bind().dialect.name == 'postgresql':
        db.execute(text('SELECT pg_advisory_xact_lock(hashtext(:k))'), {'k':'warehouse-sale:'+key})
    old = db.get(WarehouseSale,key)
    if old is not None:
        if old.branch_id != branch_id or old.payload_hash != digest:
            raise HTTPException(409, 'This request reference was already used for a different transaction')
        return old.result
    try:
        order_input, result = prepare(db, branch_id, payload)
        _lock_stock_codes(db,branch_id,[line.stock_code for line in order_input.lines])
        if payload.selling_type == 'real_sale': check_stock(db,branch_id,order_input.lines)
        receipt = WarehouseSale(id=key,branch_id=branch_id,recorded_by=user_id,payload_hash=digest,selling_type=payload.selling_type)
        db.add(receipt); db.flush()
        order = create_order(db,branch_id,order_input,operator_id=user_id,commit=False)
        movement_ids = []
        if payload.selling_type == 'real_sale':
            for line in order.lines:
                allocate_order_line(db,line.id,branch_id,line.color_breakdown,user_id,commit=False)
            movements = create_delivery_batch(db,branch_id,user_id,DeliveryBatchIn(order_id=order.id,
                delivered_on=payload.sold_on,delivery_address=order.customer_address,
                note='Warehouse Real Sale',lines=[DeliveryBatchLineIn(stock_code=l.stock_code,location=LOCATION,
                    color_breakdown=l.color_breakdown,unit=l.unit) for l in order.lines]),commit=False)
            # Keep the completed selling price on each outgoing movement as well as its order line.
            prices = {l.stock_code:l.selling_price for l in order.lines}
            for m in movements:
                m.selling_price = prices[m.stock_code]
                m.unit = next(l.unit for l in order.lines if l.stock_code == m.stock_code)
            movement_ids = [m.id for m in movements]
        result.update(request_id=key,order_id=order.id,order_no=order.order_no,movement_ids=movement_ids,
            status='pre_sale_recorded' if payload.selling_type == 'pre_sale' else 'sale_completed')
        receipt.order_id=order.id; receipt.result=result
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise
