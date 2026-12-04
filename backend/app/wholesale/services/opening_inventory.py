"""POS opening inventory parsing and atomic, once-only confirmation."""
import hashlib
import json
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from io import BytesIO
from zipfile import ZipFile, BadZipFile
from fastapi import HTTPException
from openpyxl import load_workbook
from sqlalchemy.exc import IntegrityError
from sqlalchemy import inspect
from app.wholesale.models.opening_inventory import OpeningInventoryBatch
from app.wholesale.models.entities import WholesaleUnit, ProductGroup
from app.wholesale.models.master_data import WholesaleProduct
from app.wholesale.services.master_data import product_for_stock_code
from app.wholesale.services.places import ensure_place

LOCATION = "Regional Warehouse (Original)"
LOCATIONS = (LOCATION, "Main Warehouse (Original)")

def validate_location(location):
    if location not in LOCATIONS:
        raise HTTPException(422, "Choose a supported opening-inventory warehouse")
    return location

COLOR = "Unspecified"
MAX_BYTES = 10 * 1024 * 1024
HEADERS = {"Barcode": "stock_code", "အမည်": "description", "အမျိုးအစား": "product_group", "အရေအတွက်": "quantity_pairs", "လက်လီ": "buying_price", "လက်ကား၁": "selling_price", "Unit": "unit"}

def schema_ready(db):
    return inspect(db.connection()).has_table(OpeningInventoryBatch.__tablename__)

def require_schema(db):
    if not schema_ready(db):
        raise HTTPException(503, 'Data Migration database setup is required. Install migration 20261201_warehouse_opening first.')

def batches(db, branch_id):
    if not schema_ready(db):
        return []
    q = db.query(OpeningInventoryBatch)
    if branch_id is not None:
        q = q.filter(OpeningInventoryBatch.branch_id == branch_id)
    return q.order_by(OpeningInventoryBatch.created_at.desc()).all()

def opening_rows(db, branch_id):
    return [(b, row) for b in batches(db, branch_id) for row in b.rows]

def opening_colors(db, branch_id, codes, location):
    total = sum(row["quantity_pairs"] for b, row in opening_rows(db, branch_id) if b.location == location and row["stock_code"].casefold() in {c.casefold() for c in codes})
    return {COLOR.casefold(): total} if total else {}

def legacy_group(raw):
    return {"men": ProductGroup.MAN, "man": ProductGroup.MAN, "lady": ProductGroup.LADY, "baby": ProductGroup.CHILD, "child": ProductGroup.CHILD}.get(raw.strip().lower(), ProductGroup.OTHER)

def preview(content, filename, location=LOCATION):
    validate_location(location)
    if not filename.lower().endswith('.xlsx') or len(content) > MAX_BYTES:
        raise HTTPException(422, "Upload an .xlsx file no larger than 10 MB")
    try:
        with ZipFile(BytesIO(content)) as z:
            if sum(i.file_size for i in z.infolist()) > 50 * MAX_BYTES:
                raise ValueError("Workbook is too large when expanded")
        wb = load_workbook(BytesIO(content), read_only=True, data_only=False)
    except (ValueError, BadZipFile, OSError, KeyError) as exc:
        raise HTTPException(422, "Cannot read this Excel workbook") from exc
    rows = []; errors = []; warnings = []; seen = set(); found = False
    try:
        for sheet in wb:
            mapping = None
            for number, cells in enumerate(sheet.iter_rows(values_only=True), 1):
                if number > 20000:
                    raise HTTPException(422, "Workbook exceeds 20,000 rows per sheet")
                values = [str(v).strip() if v is not None else '' for v in cells]
                normalized = [re.sub(r'\s+', '', v) for v in values]
                if 'Barcode' in normalized:
                    nonempty = [h for h in normalized if h]
                    if len(nonempty) != len(set(nonempty)):
                        errors.append(f"{sheet.title} row {number}: duplicate column headers")
                    mapping = {HEADERS[h]: i for i, h in enumerate(normalized) if h in HEADERS}
                    if not set(HEADERS.values()) <= set(mapping):
                        errors.append(f"{sheet.title}: missing required columns (including Unit and selling price)")
                        mapping = None
                    else: found = True
                    continue
                if mapping is None: continue
                def val(key):
                    i = mapping[key]
                    return values[i] if i < len(values) else ''
                if not any(values): continue
                code = val('stock_code')
                if not code:
                    if any(v.casefold() == 'total' for v in values): continue
                    if not any(val(k) for k in ['description','product_group','quantity_pairs','buying_price','selling_price','unit']): continue
                    errors.append(f"{sheet.title} row {number}: missing Barcode")
                    continue
                row = {k: val(k) for k in mapping}
                row.update(source_sheet=sheet.title, source_row=number, color=COLOR, transportation='0')
                problems = []
                if code.casefold() in seen: problems.append('duplicate Barcode')
                seen.add(code.casefold())
                for key, limit in [('stock_code',100),('description',500),('product_group',100)]:
                    if not row[key] or row[key].startswith('=') or len(row[key]) > limit:
                        problems.append(f'invalid or missing {key}')
                if row['unit'].lower() not in ('pairs', ''): problems.append('Unit must be Pairs')
                if not row['unit']: warnings.append(f"{code}: blank unit treated as pairs under the POS migration rule")
                for key in ['quantity_pairs','buying_price','selling_price']:
                    try:
                        raw = row[key]
                        if not re.fullmatch(r'(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?', raw): raise ValueError()
                        n = Decimal(raw.replace(',', ''))
                        if not n.is_finite() or n < 0 or n > Decimal('999999999999.99'): raise ValueError()
                        if key == 'quantity_pairs':
                            if n != n.to_integral_value() or n > 2147483647: raise ValueError()
                            row[key] = int(n)
                        else:
                            if n != n.quantize(Decimal('.01')): raise ValueError()
                            row[key] = str(n.quantize(Decimal('.01')))
                    except (InvalidOperation, ValueError): problems.append(f'invalid {key}')
                if problems:
                    errors.append(f"{sheet.title} row {number}: " + ', '.join(problems))
                else:
                    row['unit'] = 'pair'
                    rows.append(row)
                    if Decimal(row['selling_price']) == 0: warnings.append(f"{code}: selling price is zero")
                    if row['quantity_pairs'] == 0: warnings.append(f"{code}: zero stock")
    finally: wb.close()
    if not found: errors.append('No inventory table with the required headers found')
    if not rows: errors.append('No valid product rows found')
    canonical = [{k: row[k] for k in ['stock_code','description','product_group','quantity_pairs','buying_price','selling_price']} for row in rows]
    canonical.sort(key=lambda x: x['stock_code'].casefold())
    fingerprint = hashlib.sha256(json.dumps(canonical, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    return dict(location=location, rows=rows, errors=errors, warnings=warnings, fingerprint=fingerprint, total_pairs=sum(row['quantity_pairs'] for row in rows), successful_records=0, failed_records=len(errors))

def confirm(db, user, content, filename, opening_on, expected_fingerprint, location=LOCATION):
    require_schema(db)
    result = preview(content, filename, location)
    if result['errors']: raise HTTPException(422, result['errors'])
    if expected_fingerprint != result['fingerprint']: raise HTTPException(409, 'File changed; preview it again')
    if db.query(OpeningInventoryBatch).filter(OpeningInventoryBatch.location == location).first():
        raise HTTPException(409, 'Opening inventory already exists for this warehouse. A second import would duplicate stock.')
    batch = OpeningInventoryBatch(branch_id=user.branch_id, location=location, filename=filename[:255], fingerprint=result['fingerprint'], file_hash=hashlib.sha256(content).hexdigest(), opening_on=opening_on, recorded_by=user.id, rows=result['rows'])
    try:
        db.add(batch)
        db.flush()  # unique warehouse constraint also protects concurrent confirmations
        ensure_place(db, location)
        for row in result['rows']:
            existing = product_for_stock_code(db, row['stock_code'])
            if existing is None:
                # Pair-only legacy stock has no confirmed set/dozen conversion.
                db.add(WholesaleProduct(stock_code=row['stock_code'], description=row['description'],
                    product_group=legacy_group(row['product_group']), product_groups=[row['product_group']],
                    default_unit=WholesaleUnit.PAIR, default_unit_conversions={'pair':1},
                    default_buying_price=Decimal(row['buying_price']), default_selling_price=Decimal(row['selling_price'])))
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, 'This opening inventory has already been imported, or conflicts with an existing product') from exc
    return dict(id=batch.id, successful_records=len(batch.rows), failed_records=0, total_pairs=result['total_pairs'], location=location)
