import base64
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from starlette.concurrency import run_in_threadpool

from gpu_gate import GpuBusy, gpu_admission
from worker import (
    MAX_BASE64,
    Operation,
    Worker,
    decode_base64,
    edit,
    encode_image,
    prepare_image,
    prepare_mask,
)

MAX_BODY = 2 * MAX_BASE64 + 4096


class EditRequest(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    operation: Operation
    image_base64: str = Field(max_length=MAX_BASE64)
    mask_base64: str | None = Field(default=None, max_length=MAX_BASE64)
    dx: int | None = Field(default=None, ge=-1024, le=1024)
    dy: int | None = Field(default=None, ge=-1024, le=1024)


def create_worker() -> Worker:
    with gpu_admission():
        return Worker()


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.worker = await run_in_threadpool(create_worker)
    app.state.edit_busy = False
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/health")
async def health(request: Request) -> dict[str, object]:
    worker: Worker = request.app.state.worker
    return worker.status()


def process(worker: Worker, payload: EditRequest) -> dict[str, str]:
    image, original = prepare_image(decode_base64(payload.image_base64))
    mask = None
    if payload.operation != "segment":
        if payload.mask_base64 is None:
            raise ValueError("mask_base64 is required for remove and move")
        mask = prepare_mask(decode_base64(payload.mask_base64), original, image)
    if payload.operation == "move" and (payload.dx is None or payload.dy is None):
        raise ValueError("dx and dy are required for move")
    with gpu_admission():
        result, result_mask = edit(
            worker, payload.operation, image, mask, payload.dx or 0, payload.dy or 0
        )
    return {
        "image_base64": base64.b64encode(encode_image(result)).decode("ascii"),
        "mask_base64": base64.b64encode(encode_image(result_mask)).decode("ascii"),
    }


@app.post("/v1/edit")
async def edit_endpoint(request: Request) -> dict[str, str]:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > MAX_BODY:
            raise HTTPException(413, "Request exceeds the size limit")
        body.extend(chunk)
    try:
        payload = EditRequest.model_validate_json(body)
    except ValidationError as error:
        raise HTTPException(422, "Invalid edit request") from error
    if request.app.state.edit_busy:
        raise HTTPException(503, "ML worker is busy", headers={"Retry-After": "2"})
    request.app.state.edit_busy = True
    try:
        return await run_in_threadpool(process, request.app.state.worker, payload)
    except GpuBusy as error:
        raise HTTPException(503, str(error), headers={"Retry-After": "2"}) from error
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    finally:
        request.app.state.edit_busy = False
