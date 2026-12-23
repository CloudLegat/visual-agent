import asyncio
from typing import Any

import uvicorn
from fastapi import FastAPI, HTTPException, Request
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from agent_runtime.contracts import MAX_BASE64, BackendError, PlanRequest, Rejected, RenderRequest
from agent_runtime.diagnostics import current, gpu, stage
from agent_runtime.runtime import plan, render
from agent_runtime.studio import Studio, studio

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
gate = asyncio.Lock()


async def body(request: Request, limit: int) -> bytes:
    data = bytearray()
    try:
        async with asyncio.timeout(15):
            async for chunk in request.stream():
                if len(data) + len(chunk) > limit * MAX_BASE64 + 16384:
                    raise HTTPException(413, "Request too large")
                data.extend(chunk)
    except TimeoutError as error:
        raise HTTPException(408, "Request body timed out") from error
    return bytes(data)


async def execute(request: Request, operation: str) -> dict[str, Any]:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise HTTPException(415, "Expected application/json")
    if gate.locked():
        raise HTTPException(503, "Inference is busy", headers={"Retry-After": "2"})
    async with gate:
        data = await body(request, 3 if operation == "studio" else 2)
        try:
            return await run_in_threadpool(measured, operation, data)
        except ValidationError as error:
            raise HTTPException(422, "Invalid request fields") from error
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        except BackendError as error:
            raise HTTPException(503, str(error)) from error


def measured(operation: str, data: bytes) -> dict[str, Any]:
    events: list[dict[str, Any]] = []
    token = current.set(events)
    try:
        try:
            with stage(operation) as details:
                if operation == "studio":
                    response = studio(Studio.model_validate_json(data))
                elif operation == "plan":
                    response = plan(PlanRequest.model_validate_json(data))
                else:
                    response = render(RenderRequest.model_validate_json(data))
                details["used_mib_end"] = gpu()
        except Rejected as error:
            if operation != "studio":
                raise
            response = {"verified": False, "reason": str(error)}
        return {**response, "diagnostics": events}
    finally:
        current.reset(token)


@app.post("/v1/studio")
async def studio_endpoint(request: Request) -> dict[str, Any]:
    return await execute(request, "studio")


@app.post("/v1/plan")
async def plan_endpoint(request: Request) -> dict[str, Any]:
    return await execute(request, "plan")


@app.post("/v1/render")
async def render_endpoint(request: Request) -> dict[str, Any]:
    return await execute(request, "render")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8788, workers=1, proxy_headers=False)
