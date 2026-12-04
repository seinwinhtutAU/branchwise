from datetime import date
from io import BytesIO
from types import SimpleNamespace
import pytest
from fastapi import HTTPException
from openpyxl import Workbook
from app.wholesale.services.opening_inventory import preview, confirm, LOCATION
from app.wholesale.services.inventory import _available_pairs, available_color_pairs_for_stock_code, incoming_movements, _has_warehouse_stock_record
from app.wholesale.services.stock_records import stock_records
from app.wholesale.models.opening_inventory import OpeningInventoryBatch
from app.wholesale.models.entities import SupplierVoucher, Shipment


def workbook(rows=None):
    w = Workbook(); s = w.active
    s.append(['စဉ်', 'Barcode', 'အမည်', 'အမျိုးအစား', 'နေရာ', 'အရေ အတွက်', 'Unit', 'လက်လီ', 'လက်ကား ၁'])
    for row in rows or [[1, '001-A', 'Original name', 'Lady', 'Old location', '13', 'Pairs', '100.25', '0']]: s.append(row)
    s.append(['', '', '', '', 'Total', '13'])
    b = BytesIO(); w.save(b); return b.getvalue()


def test_preview_pairs_prices_and_zero_warning():
    p = preview(workbook(), 'stock.xlsx')
    assert not p['errors']
    assert p['total_pairs'] == 13
    assert p['rows'][0]['buying_price'] == '100.25'
    assert p['rows'][0]['unit'] == 'pair'
    assert p['warnings'] == ['001-A: selling price is zero']


def test_duplicate_invalid_and_formula_rows():
    rows = [[1,'A','desc','Lady','old',1,'Pairs',100,200], [2,'a','desc','Lady','old','1.5','Sets','=1+1',200]]
    p = preview(workbook(rows), 'stock.xlsx')
    assert any('duplicate Barcode' in e and 'quantity_pairs' in e and 'buying_price' in e for e in p['errors'])


def test_opening_is_available_not_purchase_and_repeat_blocked(db_session):
    data = workbook(); user = SimpleNamespace(id='opening-tester', branch_id=None)
    p = preview(data, 'stock.xlsx')
    saved = confirm(db_session, user, data, 'stock.xlsx', date(2026,12,1), p['fingerprint'])
    assert saved['total_pairs'] == 13
    assert _available_pairs(db_session, None, '001-A', LOCATION) == 13
    assert available_color_pairs_for_stock_code(db_session, None, '001-A') == {'unspecified':13}
    assert _has_warehouse_stock_record(db_session, None, LOCATION)
    stock = next(s for s in stock_records(db_session, None) if s['stock_code'] == '001-A')
    assert stock['on_hand_pairs'] == stock['available_pairs'] == stock['warehouse_pairs'] == 13
    assert stock['at_gate_pairs'] == 0
    assert 'opening_inventory' in stock['sources']
    assert len(incoming_movements(db_session, None)) == 1
    assert db_session.query(SupplierVoucher).count() == db_session.query(Shipment).count() == 0
    with pytest.raises(HTTPException) as err:
        confirm(db_session, user, data, 'renamed.xlsx', date(2026,12,1), p['fingerprint'])
    assert err.value.status_code == 409
    assert db_session.query(OpeningInventoryBatch).count() == 1


def test_invalid_confirm_does_not_write(db_session):
    data = workbook([[1,'A','desc','Lady','old',-1,'Pairs',100,200]])
    with pytest.raises(HTTPException): confirm(db_session, SimpleNamespace(id='x', branch_id=None), data, 'a.xlsx', date.today(), 'x')
    assert db_session.query(OpeningInventoryBatch).count() == 0


def test_pair_only_conversion_cannot_invent_sets():
    from app.wholesale.services.colors import color_qty_pairs
    from app.wholesale.models.entities import WholesaleUnit
    assert color_qty_pairs('Unspecified13p', WholesaleUnit.PAIR, {'pair':1}) == 13
    with pytest.raises(HTTPException) as exc:
        color_qty_pairs('Unspecified1s', WholesaleUnit.PAIR, {'pair':1})
    assert exc.value.status_code == 422


def test_sequence_only_trailing_row_is_ignored():
    w = Workbook(); s = w.active
    s.append(['စဉ်','Barcode','အမည်','အမျိုးအစား','အရေအတွက်','Unit','လက်လီ','လက်ကား ၁'])
    s.append([1,'A','desc','Lady',6,'Pairs',100,200])
    s.append([2,'','','','','','',''])
    b = BytesIO(); w.save(b)
    assert preview(b.getvalue(), 'stock.xlsx')['errors'] == []


def test_secondary_warehouse_separate_from_central(db_session):
    user = SimpleNamespace(id='tester', branch_id=None)
    central_wb = workbook()
    p = preview(central_wb, 'central.xlsx')
    confirm(db_session, user, central_wb, 'central.xlsx', date(2026,12,1), p['fingerprint'])
    location = 'East Warehouse (Original)'
    data = workbook([[1,'MLM-001','East warehouse item','Lady','old',17,'Pairs',100,200]])
    p = preview(data, 'east.xlsx', location)
    saved = confirm(db_session, user, data, 'east.xlsx', date(2026,12,1), p['fingerprint'], location)
    assert saved['location'] == location
    assert _available_pairs(db_session, None, 'MLM-001', location) == 17
    assert _available_pairs(db_session, None, 'MLM-001', LOCATION) == 0
    assert _available_pairs(db_session, None, '001-A', LOCATION) == 13
    with pytest.raises(HTTPException) as exc:
        confirm(db_session, user, data, 'east.xlsx', date(2026,12,1), p['fingerprint'], location)
    assert exc.value.status_code == 409


def test_unsupported_warehouse_rejected():
    with pytest.raises(HTTPException): preview(workbook(), 'a.xlsx', 'Another warehouse')


def test_blank_unit_uses_confirmed_pos_pair_rule_with_warning():
    p = preview(workbook([[1,'A','desc','Lady','old',1,'',100,200]]), 'east.xlsx', 'East Warehouse (Original)')
    assert not p['errors']
    assert p['total_pairs'] == 1
    assert p['rows'][0]['unit'] == 'pair'
    assert any('blank unit' in w for w in p['warnings'])
