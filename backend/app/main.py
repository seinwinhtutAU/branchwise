import json
import logging

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.orm.exc import StaleDataError

from app.config import get_settings
from app.core.media_hmac import sign_media_urls_in_payload
from app.routers import auth, branches, health, settings, users
from app.retail.routers import (
    chat,
    knowledge,
    checking,
    dashboard,
    data_overview,
    daily_costs,
    import_completeness,
    import_health,
    imports,
    inventory,
    purchasing,
    purchases,
    salaries,
    sales,
    zero_selling,
    warnings,
)
from app.wholesale.routers import (
    customers as wholesale_customers,
    export as wholesale_export,
    finance as wholesale_finance,
    inventory as wholesale_inventory,
    master_data as wholesale_master_data,
    monitoring as wholesale_monitoring,
    orders as wholesale_orders,
    receivings as wholesale_receivings,
    stock_transfers as wholesale_stock_transfers,
    dashboard as wholesale_dashboard,
    search as wholesale_search,
    shipments as wholesale_shipments,
    supplier_vouchers as wholesale_supplier_vouchers,
    write_offs as wholesale_write_offs,
)
from app.wholesale.routers import opening_inventory, warehouse_selling
from app.grocery import router as grocery_router
from app.grocery.router import media_router as grocery_media_router


def create_app() -> FastAPI:
    app = FastAPI(title="branchwise backend")
    app_settings = get_settings()
    logger = logging.getLogger(__name__)

    @app.middleware("http")
    async def _catch_unhandled_errors_inside_cors(request: Request, call_next):
        try:
            response = await call_next(request)
        except StaleDataError:
            return JSONResponse(
                {"detail": "This record was modified by another request. Please refresh and try again."},
                status_code=409,
            )
        except Exception as exc:
            logger.exception("Unhandled error on %s %s", request.method, request.url.path, exc_info=exc)
            return JSONResponse({"detail": "Internal Server Error"}, status_code=500)
        if (
            request.url.path.startswith("/api/grocery/")
            and 200 <= response.status_code < 300
            and "application/json" in response.headers.get("content-type", "")
            and not response.headers.get("content-encoding")
        ):
            body = b"".join([chunk async for chunk in response.body_iterator])
            # Fast-path: responses without any grocery image paths need no JSON parse/walk/re-encode
            if b"/api/grocery/images/" not in body:
                headers = dict(response.headers)
                headers["content-length"] = str(len(body))
                return Response(
                    content=body,
                    status_code=response.status_code,
                    headers=headers,
                    media_type=response.media_type,
                )
            try:
                parsed = json.loads(body)
                signed = sign_media_urls_in_payload(parsed)
                new_body = json.dumps(signed).encode("utf-8")
                headers = dict(response.headers)
                headers["content-length"] = str(len(new_body))
                return Response(
                    content=new_body,
                    status_code=response.status_code,
                    headers=headers,
                    media_type=response.media_type,
                )
            except ValueError:
                headers = dict(response.headers)
                headers["content-length"] = str(len(body))
                return Response(
                    content=body,
                    status_code=response.status_code,
                    headers=headers,
                    media_type=response.media_type,
                )
        return response

    app.add_middleware(GZipMiddleware, minimum_size=1000)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=app_settings.cors_origins,
        allow_origin_regex=r"^(https?://(localhost|127\.0\.0\.1)(:\d+)?|https://.*\.vercel\.app)$",
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "Accept",
            "Origin",
            "User-Agent",
            "Idempotency-Key",
        ],
    )

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(inventory.router)
    app.include_router(imports.router)
    app.include_router(import_health.router)
    app.include_router(import_completeness.router)
    app.include_router(branches.router)
    app.include_router(data_overview.router)
    app.include_router(daily_costs.router)
    app.include_router(sales.router)
    app.include_router(zero_selling.router)
    app.include_router(purchases.router)
    app.include_router(salaries.router)
    app.include_router(purchasing.router)
    app.include_router(warnings.router)
    app.include_router(settings.router)
    app.include_router(users.router)
    app.include_router(chat.router)
    app.include_router(knowledge.router)
    app.include_router(checking.router)
    app.include_router(dashboard.router)
    app.include_router(wholesale_shipments.router)
    app.include_router(wholesale_receivings.router)
    app.include_router(wholesale_supplier_vouchers.router)
    app.include_router(wholesale_orders.router)
    app.include_router(wholesale_inventory.router)
    app.include_router(opening_inventory.router)
    app.include_router(warehouse_selling.router)
    app.include_router(wholesale_stock_transfers.router)
    app.include_router(wholesale_customers.router)
    app.include_router(wholesale_master_data.router)
    app.include_router(wholesale_monitoring.router)
    app.include_router(wholesale_finance.router)
    app.include_router(wholesale_write_offs.router)
    app.include_router(wholesale_export.router)
    app.include_router(wholesale_dashboard.router)
    app.include_router(wholesale_search.router)
    app.include_router(grocery_router, prefix="/api/grocery", tags=["Grocery"])
    app.include_router(grocery_media_router, prefix="/api/grocery", tags=["Grocery"])

    return app


app = create_app()
