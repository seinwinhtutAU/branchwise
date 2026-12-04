from datetime import date
from fastapi import APIRouter, Depends, UploadFile, File, Form, HTTPException
from sqlalchemy.orm import Session
from app.core.security import get_current_app_user
from app.db.session import get_db
from app.models.user import User
from app.wholesale.routers.common import require_wholesale
from app.wholesale.services import opening_inventory as service

router = APIRouter(prefix="/api/wholesale/data-migration", tags=["wholesale"])

async def content(file):
    data = await file.read(service.MAX_BYTES + 1)
    if len(data) > service.MAX_BYTES: raise HTTPException(422, 'File exceeds 10 MB')
    return data

@router.post('/preview')
async def preview(file: UploadFile = File(...), location: str = Form(service.LOCATION), user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    service.require_schema(db)
    result = service.preview(await content(file), file.filename or '', location)
    if db.query(service.OpeningInventoryBatch).filter(service.OpeningInventoryBatch.location == location).first():
        result['errors'].append('Opening inventory already exists for this warehouse; confirmation is blocked')
    return result

@router.post('/confirm', status_code=201)
async def confirm(file: UploadFile = File(...), opening_on: date = Form(...), fingerprint: str = Form(...), location: str = Form(service.LOCATION), user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    service.require_schema(db)
    return service.confirm(db, user, await content(file), file.filename or '', opening_on, fingerprint, location)

@router.get('/history')
def history(user: User = Depends(get_current_app_user), db: Session = Depends(get_db)):
    require_wholesale(user)
    service.require_schema(db)
    return [dict(id=b.id, filename=b.filename, location=b.location, opening_on=b.opening_on, created_at=b.created_at, recorded_by=b.recorded_by, successful_records=len(b.rows), failed_records=0, total_pairs=sum(r['quantity_pairs'] for r in b.rows)) for b in service.batches(db, user.branch_id)]
