$ErrorActionPreference = 'Stop'
$directory = Join-Path (Split-Path $PSScriptRoot -Parent) 'artifacts\photos'
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'photos.json') -Raw -Encoding UTF8 | ConvertFrom-Json
New-Item -ItemType Directory -Path $directory -Force | Out-Null

foreach ($photo in $manifest) {
    $target = Join-Path $directory $photo.file
    if (Test-Path -LiteralPath $target) {
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ne $photo.sha256) {
            throw "Existing photo failed SHA-256 verification: $target"
        }
        continue
    }
    $temporary = Join-Path $directory ([Guid]::NewGuid().ToString() + '.part')
    try {
        Invoke-WebRequest -Uri $photo.download_url -UserAgent 'VisualAgentPhotoBenchmark/1.0 (local Wikimedia Commons photo benchmark)' -OutFile $temporary -UseBasicParsing
        if ((Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash -ne $photo.sha256) {
            throw "Download failed SHA-256 verification: $($photo.file)"
        }
        [IO.File]::Move($temporary, $target)
    } finally {
        if (Test-Path -LiteralPath $temporary) {
            Remove-Item -LiteralPath $temporary
        }
    }
}
