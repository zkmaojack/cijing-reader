# 生成安装包：先编译软件和卸载程序，再把它们打包进安装程序。
# 用法：powershell -ExecutionPolicy Bypass -File tools/build-installer.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot)
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $PWD 'target' }
$payload = Join-Path $target 'payload'
$dist = Join-Path $target 'dist'
New-Item -ItemType Directory -Force $payload, $dist | Out-Null

cargo build --release --offline
if ($LASTEXITCODE) { exit $LASTEXITCODE }
cargo build --release --offline -p yujie-setup
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Copy-Item "$target/release/yujie-reader.exe" $payload
# 安装后没有 licenses 文件夹，所以把 CPUI 的许可全文附在声明后面。
Get-Content -Encoding utf8 THIRD_PARTY_NOTICES.md, licenses/cpui/NOTICE, licenses/cpui/LICENSE | Set-Content -Encoding utf8 "$payload/THIRD_PARTY_NOTICES.md"
Copy-Item "$target/release/yujie-setup.exe" "$payload/uninstall.exe"

$env:YUJIE_PAYLOAD = $payload
cargo build --release --offline -p yujie-setup --features payload
if ($LASTEXITCODE) { exit $LASTEXITCODE }
$version = [regex]::Match((Get-Content Cargo.toml -Raw), 'version = "([^"]+)"').Groups[1].Value
$setup = "$dist/yujie-reader-v$version-setup.exe"
Copy-Item "$target/release/yujie-setup.exe" $setup
# 用 LF 结尾，否则 sha256sum -c 找不到文件。
$sum = "$((Get-FileHash $setup -Algorithm SHA256).Hash.ToLower())  $(Split-Path $setup -Leaf)`n"
[IO.File]::WriteAllText("$dist/SHA256SUMS.txt", $sum)
Get-ChildItem $dist | Select-Object Name, Length
