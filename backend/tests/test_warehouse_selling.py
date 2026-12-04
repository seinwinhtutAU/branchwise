from datetime import date
from uuid import uuid4
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from app.wholesale.models.master_data import WholesaleCustomer, WholesaleProduct
from app.wholesale.models.entities import CustomerOrder, WholesaleStockMovement, WholesalePayment, WholesaleUnit
from app.wholesale.models.warehouse_sale import WarehouseSale
from app.wholesale.schemas.warehouse_selling import SellingIn
from app.wholesale.services.warehouse_selling import confirm, preview
from app.wholesale.services.opening_inventory import confirm as import_stock, preview as preview_stock, LOCATION
from app.wholesale.services.inventory import _available_pairs
from tests.test_warehouse_opening import workbook


def setup(db):
    customer=WholesaleCustomer(name='Test buyer',active=True,phone='',address='Customer address')
    db.add(customer); db.commit()
    data=workbook()
    p=preview_stock(data,'stock.xlsx')
    import_stock(db,SimpleNamespace(id='tester',branch_id=None),data,'stock.xlsx',date(2026,12,1),p['fingerprint'])
    return customer.id


def payload(customer,kind='real_sale',qty=2):
    return SellingIn(request_id=uuid4(),selling_type=kind,customer_id=customer,sold_on=date(2026,12,1),lines=[dict(stock_code='001-A',color='Unspecified',quantity=qty,unit='pair',price_per_pair='100.25')])


def test_pre_sale_no_deduction_or_payment(db_session):
    customer=setup(db_session)
    p=payload(customer,'pre_sale',100)
    result=confirm(db_session,None,'tester',p)
    assert result['status']=='pre_sale_recorded'
    assert result['movement_ids']==[]
    assert _available_pairs(db_session,None,'001-A',LOCATION)==13
    assert db_session.query(WholesaleStockMovement).count()==0
    assert db_session.query(WholesalePayment).count()==0
    assert db_session.query(CustomerOrder).one().lines[0].allocated_quantity_pairs==0


def test_real_sale_and_retry_exactly_once(db_session):
    customer=setup(db_session);p=payload(customer)
    result=confirm(db_session,None,'tester',p)
    assert result['total']=='200.50'
    assert _available_pairs(db_session,None,'001-A',LOCATION)==11
    assert confirm(db_session,None,'tester',p)==result
    assert db_session.query(WholesaleStockMovement).count()==1
    assert db_session.query(CustomerOrder).count()==1
    assert db_session.query(WholesalePayment).count()==0
    assert db_session.query(WarehouseSale).count()==1


def test_insufficient_stock_rolls_back(db_session):
    customer=setup(db_session)
    with pytest.raises(HTTPException):confirm(db_session,None,'tester',payload(customer,qty=14))
    assert db_session.query(CustomerOrder).count()==0
    assert db_session.query(WarehouseSale).count()==0
    assert _available_pairs(db_session,None,'001-A',LOCATION)==13


def test_reserved_stock_not_consumed(db_session):
    from app.wholesale.services.orders import allocate_order_line
    customer=setup(db_session)
    pre=confirm(db_session,None,'tester',payload(customer,'pre_sale',12))
    order=db_session.get(CustomerOrder,pre['order_id'])
    allocate_order_line(db_session,order.lines[0].id,None,'Unspecified12p','tester')
    with pytest.raises(HTTPException):confirm(db_session,None,'tester',payload(customer,qty=2))
    assert _available_pairs(db_session,None,'001-A',LOCATION)==13


def test_pair_product_rejects_unconfirmed_set(db_session):
    customer=setup(db_session);p=payload(customer)
    p.lines[0].unit=WholesaleUnit.SET
    with pytest.raises(HTTPException):preview(db_session,None,p)


def test_confirmed_unit_conversion_and_total(db_session):
    customer=setup(db_session)
    product=db_session.query(WholesaleProduct).one()
    product.default_unit_conversions={'pair':1,'set':6,'dozen':12};db_session.commit()
    p=payload(customer,qty=1);p.lines[0].unit=WholesaleUnit.DOZEN
    result=confirm(db_session,None,'tester',p)
    assert result['total']=='1203.00'
    assert _available_pairs(db_session,None,'001-A',LOCATION)==1


def test_failed_later_line_is_atomic(db_session, monkeypatch):
    from app.wholesale.services import warehouse_selling as service
    customer=setup(db_session)
    original=service.create_delivery_batch
    def fail_after_delivery(*args,**kwargs):
        original(*args,**kwargs)
        raise RuntimeError('Simulated finalization failure')
    monkeypatch.setattr(service,'create_delivery_batch',fail_after_delivery)
    with pytest.raises(RuntimeError): confirm(db_session,None,'tester',payload(customer))
    assert db_session.query(WholesaleStockMovement).count()==0
    assert db_session.query(CustomerOrder).count()==0
    assert db_session.query(WarehouseSale).count()==0
    assert _available_pairs(db_session,None,'001-A',LOCATION)==13


def test_duplicate_reference_different_payload_rejected(db_session):
    customer=setup(db_session);p=payload(customer)
    confirm(db_session,None,'tester',p)
    p.lines[0].quantity=3
    with pytest.raises(HTTPException) as exc:confirm(db_session,None,'tester',p)
    assert exc.value.status_code==409
    assert _available_pairs(db_session,None,'001-A',LOCATION)==11


def test_stock_record_and_revenue_match_real_sale(db_session):
    from app.wholesale.services.stock_records import stock_records
    from app.wholesale.services.dashboard import _delivery_rows, _delivered_amount
    customer=setup(db_session)
    confirm(db_session,None,'tester',payload(customer,'pre_sale',3))
    confirm(db_session,None,'tester',payload(customer))
    stock=next(r for r in stock_records(db_session,None) if r['stock_code']=='001-A')
    assert stock['on_hand_pairs']==stock['warehouse_pairs']==stock['available_pairs']==11
    rows=_delivery_rows(db_session,None,date(2026,12,1),date(2026,12,1))
    assert len(rows)==1
    assert _delivered_amount(rows[0]) == (2,200.5)


def test_catalog_stock_matches_sale_inventory(db_session):
    from app.wholesale.routers.warehouse_selling import catalog
    from app.models.user import UserRole
    customer=setup(db_session)
    confirm(db_session,None,'tester',payload(customer))
    result=catalog(SimpleNamespace(role=UserRole.ADMIN,branch_id=None),db_session)
    product=next(p for p in result['products'] if p['stock_code']=='001-A')
    assert product['colors']=={'unspecified':11}


@pytest.mark.usefixtures('all_places_are_warehouses')
def test_newly_received_stock_can_be_sold(db_session):
    from tests.test_wholesale_inventory import _branch, _incoming_stock
    from app.wholesale.models.entities import Receiving, ProductGroup
    customer=setup(db_session)
    branch=_branch(db_session)
    _incoming_stock(db_session,branch)
    receiving=db_session.query(Receiving).one();receiving.gate=LOCATION
    db_session.add(WholesaleProduct(stock_code='A1001',description='New stock',product_group=ProductGroup.MAN,
        default_unit=WholesaleUnit.SET,default_unit_conversions={'pair':1,'set':6,'dozen':12}))
    db_session.commit()
    p=payload(customer,qty=1)
    p.lines[0].stock_code='A1001';p.lines[0].color='black';p.lines[0].unit=WholesaleUnit.SET
    before=_available_pairs(db_session,branch.id,'A1001',LOCATION)
    assert before>=6
    confirm(db_session,branch.id,'tester',p)
    assert _available_pairs(db_session,branch.id,'A1001',LOCATION)==before-6
