from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session, selectinload
from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.services.branches import resolve_wholesale_branch_id
from app.wholesale.routers.common import require_wholesale
from app.wholesale.schemas.warehouse_selling import SellingIn
from app.wholesale.services import warehouse_selling as service
from app.wholesale.models.master_data import WholesaleProduct, WholesaleCustomer
from app.wholesale.services.inventory import allocated_movements
from app.wholesale.services.stock_records import stock_records
from app.wholesale.services.master_data import stock_code_identity_map
from app.wholesale.services.colors import color_qty_pairs_by_color
from app.wholesale.models.entities import WholesaleUnit
from collections import defaultdict
router = APIRouter(prefix='/api/wholesale/warehouse-selling', tags=['wholesale'])

@router.get('/catalog')
def catalog(user: User=Depends(get_current_app_user),db: Session=Depends(get_db)):
    require_wholesale(user)
    products = db.query(WholesaleProduct).options(selectinload(WholesaleProduct.stock_aliases)).filter(WholesaleProduct.active.is_(True)).all()
    # Load inventory and reservations in batches, not one network query per product.
    code_map = stock_code_identity_map(db)
    code_for = lambda code: code_map.get(code.strip().casefold(), code.strip().upper())
    physical = defaultdict(lambda: defaultdict(int))
    for record in stock_records(db,user.branch_id):
        for location in record['locations']:
            if location['location'] != service.LOCATION: continue
            for color, qty in color_qty_pairs_by_color(location['warehouse_colors'],WholesaleUnit.PAIR).items():
                physical[code_for(record['stock_code'])][color] += qty
    for movement in allocated_movements(db,user.branch_id):
        for color, qty in color_qty_pairs_by_color(movement['color_breakdown'],WholesaleUnit.PAIR).items():
            physical[code_for(movement['stock_code'])][color] -= qty
    return dict(location=service.LOCATION,
        customers=[dict(id=c.id,name=c.name) for c in db.query(WholesaleCustomer).filter(WholesaleCustomer.active.is_(True)).all()],
        products=[dict(stock_code=p.stock_code,description=p.description,
            barcodes=[a.stock_code for a in p.stock_aliases],product_groups=p.product_groups,
            price_per_pair=str(p.default_selling_price), conversions=p.default_unit_conversions,
            colors={color:max(0,qty) for color,qty in physical[code_for(p.stock_code)].items()}) for p in products])

@router.post('/preview')
def preview(payload: SellingIn,user: User=Depends(get_current_app_user),db: Session=Depends(get_db)):
    require_wholesale(user)
    return service.preview(db,resolve_wholesale_branch_id(user,payload.branch_id,db),payload)

@router.post('/confirm',status_code=201)
def confirm(payload: SellingIn,user: User=Depends(get_current_app_user),db: Session=Depends(get_db)):
    require_wholesale(user)
    return service.confirm(db,resolve_wholesale_branch_id(user,payload.branch_id,db),user.id,payload)
