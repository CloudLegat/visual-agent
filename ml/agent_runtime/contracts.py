import base64
from io import BytesIO
from typing import Annotated, Literal

from PIL import Image, ImageOps
from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_BASE64 = 6 * 1024 * 1024
MAX_EDGE = 1024
Encoded = Annotated[str, Field(min_length=1, max_length=MAX_BASE64)]
Coordinate = Annotated[int, Field(ge=0, le=1000)]
Offset = Annotated[int, Field(ge=-1024, le=1024)]
Box = tuple[Coordinate, Coordinate, Coordinate, Coordinate]
Tool = Literal["move", "remove", "replace", "generate", "lock", "unlock", "undo", "inspect"]


class Contract(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")


class Step(Contract):
    tool: Tool
    target: str | None = Field(default=None, min_length=1, max_length=180)
    prompt: str | None = Field(default=None, min_length=1, max_length=480)
    dx: Offset | None = None
    dy: Offset | None = None
    box: Box | None = None

    @model_validator(mode="after")
    def check_geometry(self) -> "Step":
        if self.box and (self.box[0] >= self.box[2] or self.box[1] >= self.box[3]):
            raise ValueError("Expected an ordered, nonempty xyxy box")
        return self


class Workspace(Contract):
    labels: list[Annotated[str, Field(min_length=1, max_length=48)]] = Field(max_length=32)
    layout: bool
    removed: bool


class PlanRequest(Contract):
    workspace: Workspace | None = None
    text: str = Field(min_length=1, max_length=1600)
    image_base64: Encoded | None = None
    context: str | None = Field(default=None, max_length=1600)


class Intent(Contract):
    mode: Literal["visual_question", "edit", "clarify"] = Field(
        description="visual_question: a question about or description of the image. "
        "edit: an explicit command to change the image. clarify: unclear or mixed text."
    )
    tools: list[Tool] = Field(
        max_length=8,
        description="Editing tools explicitly requested by the text. Empty unless mode is edit.",
    )


class Answer(Contract):
    answer: str = Field(
        min_length=1,
        max_length=800,
        description="A short, direct answer to the question based on what the image shows, "
        "written in the requested language.",
    )


class Plan(Contract):
    steps: list[Step] = Field(max_length=4)
    clarification: str | None = Field(default=None, min_length=1, max_length=400)
    answer: str | None = Field(default=None, min_length=1, max_length=800)


class TargetVerdict(Contract):
    complete_target: bool = Field(
        description="True only if the right panel contains the whole intended object and nothing else."
    )


class SceneDescription(Contract):
    subject: str = Field(
        min_length=1,
        max_length=160,
        description="The main foreground subject in a few literal words: what kind of thing or "
        "creature it actually is and its main colors. Write none if there is no clear subject.",
    )
    visible_parts: str = Field(
        min_length=1,
        max_length=200,
        description="Which parts of the main subject are visible and which are missing, empty, "
        "hidden or cut off by the image edge.",
    )
    setting: str = Field(
        min_length=1,
        max_length=160,
        description="The background or environment in a few literal words.",
    )
    defects: str = Field(
        min_length=1,
        max_length=200,
        description="Visible defects: melted, smeared or blob-like shapes, distorted or missing "
        "parts, cut-off edges, seams or pasted blocks. Write none if there are none.",
    )
    malformed: bool = Field(
        description="True if the main subject is missing, melted, smeared, blob-like, distorted, "
        "incomplete or cut off."
    )


class Criteria(Contract):
    subject: str = Field(
        min_length=1,
        max_length=80,
        description="Only the head noun of the requested main thing or creature with the words "
        "fused to it, copied from the request, at most four words, e.g. 'cat astronaut' or "
        "'golden retriever puppy'. Never the whole request.",
    )
    attributes: list[Annotated[str, Field(min_length=1, max_length=60)]] = Field(
        max_length=4,
        description="Each separate property the request explicitly states, such as one color, "
        "count, clothing item, pose or setting, as a short phrase copied from the request without "
        "labels. Leave out properties the request does not state. Empty if it states none.",
    )


class RenderRequest(Contract):
    image_base64: Encoded | None = None
    step: Step
    locked_mask_base64: Encoded | None = None


class Rejected(ValueError):
    pass


class BackendError(RuntimeError):
    pass


def decode(data: str, *, mask: bool = False) -> Image.Image:
    try:
        if len(data) > MAX_BASE64:
            raise ValueError
        raw = base64.b64decode(data, validate=True)
        with Image.open(BytesIO(raw), formats=("PNG",) if mask else ("PNG", "JPEG", "WEBP")) as source:
            if max(source.size) > MAX_EDGE or getattr(source, "n_frames", 1) != 1:
                raise ValueError
            oriented = ImageOps.exif_transpose(source)
            rgba = oriented.convert("RGBA")
            if rgba.getchannel("A").getextrema() != (255, 255):
                raise ValueError
            return rgba.convert("L" if mask else "RGB")
    except (ValueError, OSError, Image.DecompressionBombError) as error:
        raise ValueError("Expected an opaque single-frame image at most 1024 px per edge") from error


def encode(image: Image.Image) -> str:
    with BytesIO() as buffer:
        image.save(buffer, format="PNG")
        return base64.b64encode(buffer.getvalue()).decode("ascii")
