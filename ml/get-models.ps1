param([switch]$Full, [switch]$Experimental, [switch]$Agent)
$ErrorActionPreference = 'Stop'
$directory = Join-Path $PSScriptRoot 'models'
New-Item -ItemType Directory -Path $directory -Force | Out-Null

function Save-VerifiedModel([string]$Name, [string]$Url, [string]$Sha256) {
    $target = Join-Path $directory $Name
    if (Test-Path -LiteralPath $target) {
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $Sha256) {
            throw "Existing model failed SHA-256 verification: $target"
        }
        return
    }
    $temporary = Join-Path $directory ([Guid]::NewGuid().ToString() + '.part')
    try {
        Invoke-WebRequest -Uri $Url -OutFile $temporary -UseBasicParsing
        if ((Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash -ne $Sha256) {
            throw "Download failed SHA-256 verification: $Name"
        }
        [IO.File]::Move($temporary, $target)
    } finally {
        if (Test-Path -LiteralPath $temporary) {
            Remove-Item -LiteralPath $temporary
        }
    }
}

$rembg = 'https://github.com/danielgatis/rembg/releases/download/v0.0.0'
Save-VerifiedModel 'u2netp.onnx' "$rembg/u2netp.onnx" '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8'
Save-VerifiedModel 'lama_fp32.onnx' 'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e46893/lama_fp32.onnx' '1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6'
if ($Full) {
    Save-VerifiedModel 'u2net.onnx' "$rembg/u2net.onnx" '8d10d2f3bb75ae3b6d527c77944fc5e7dcd94b29809d47a739a7a728a912b491'
}

if ($Experimental -or $Agent) {
    Save-VerifiedModel 'birefnet.onnx' 'https://huggingface.co/onnx-community/BiRefNet-ONNX/resolve/534d3c82d3bb8b2f0867db6dfbc3a525b8e42f67/onnx/model_fp16.onnx' '3654c741eb80bd926ada8fed1713b506ccf8d30eb1f6487e87eb9f234f33df09'
    Save-VerifiedModel 'isnet-general-use.onnx' "$rembg/isnet-general-use.onnx" '60920e99c45464f2ba57bee2ad08c919a52bbf852739e96947fbb4358c0d964a'
}

if ($Agent) {
    Save-VerifiedModel 'flux-2-klein-4b-Q5_K_M.gguf' 'https://huggingface.co/unsloth/FLUX.2-klein-4B-GGUF/resolve/a09d5bb51ac4000ccd9643d10e9db3ed14200508/flux-2-klein-4b-Q5_K_M.gguf' '58c01c75fee2272eadb127f53e26dd05a5a8e7f812e37c36fa44603301f91e54'
    Save-VerifiedModel 'Qwen3-4B-Q5_K_M.gguf' 'https://huggingface.co/unsloth/Qwen3-4B-GGUF/resolve/22c9fc8a8c7700b76a1789366280a6a5a1ad1120/Qwen3-4B-Q5_K_M.gguf' '37edbd37f5b7a4d4e7a766400c57def1f790e809de03513b86bf11bb06979695'
    Save-VerifiedModel 'flux2-vae.safetensors' 'https://huggingface.co/Comfy-Org/flux2-klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors' '868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3'
}
