# Build Mowan-Agent-Setup.exe installer
$ErrorActionPreference = "Stop"

Write-Host "======================================================" -ForegroundColor Cyan
Write-Host "      Mowan Agent (魔丸) Windows Setup.exe Builder    " -ForegroundColor Cyan
Write-Host "======================================================" -ForegroundColor Cyan

$root = $PSScriptRoot | Split-Path -Parent
Push-Location $root

# 1. Build launcher
Write-Host "`n[1/5] Building launcher..." -ForegroundColor Yellow
$env:GOCACHE = Join-Path $root ".gocache"
Push-Location "$root\launcher"
$env:GOOS = "windows"; $env:GOARCH = "amd64"
go build -ldflags="-H windowsgui -s -w" -o "$root\Mowan-Agent.exe" .
Pop-Location
Write-Host "✓ Launcher built: Mowan-Agent.exe" -ForegroundColor Green

# 1b. Build uninstaller
Push-Location "$root\uninstaller"
$env:GOOS = "windows"; $env:GOARCH = "amd64"
go build -ldflags="-H windowsgui -s -w" -o "$root\Uninstall.exe" .
Pop-Location
Write-Host "✓ Uninstaller built: Uninstall.exe" -ForegroundColor Green

# 2. Prepare embedded node runtime
Write-Host "`n[2/5] Preparing embedded Node.js runtime..." -ForegroundColor Yellow
New-Item -ItemType Directory -Force -Path "$root\runtime" | Out-Null
$sysNode = (Get-Command node).Source
Copy-Item $sysNode "$root\runtime\node.exe" -Force
Write-Host "✓ Embedded runtime ready: runtime\node.exe" -ForegroundColor Green

# 3. Build installer base shell
Write-Host "`n[3/5] Compiling native Win32 installer..." -ForegroundColor Yellow
Push-Location "$root\installer"
go build -ldflags="-H windowsgui -s -w" -o "$root\installer\installer-base.exe" .
Pop-Location
Write-Host "✓ Installer shell built: installer\installer-base.exe" -ForegroundColor Green

# 4. Ensure ptc-runtime-node lib/ is freshly built via tsc (lib/types) + tsdown (lib/index.js + lib/process.js), then generate clean flat bundle, obfuscate proprietary code, and pack payload archive
Write-Host "`n[4/5] Rebuilding ptc-runtime-node & generating hoisted flat bundle..." -ForegroundColor Yellow
$ptcPkgDir = "$root\packages\ptc-runtime\ptc-runtime-node"
$ptcLibDir = "$ptcPkgDir\lib"
if (Test-Path $ptcLibDir) { Remove-Item -Recurse -Force $ptcLibDir }
& "$root\node_modules\.bin\tsc.cmd" -b "$ptcPkgDir\tsconfig.json"
if ($LASTEXITCODE -ne 0) {
    throw "tsc -b ptc-runtime-node failed with exit code $LASTEXITCODE"
}
& "$root\node_modules\.bin\tsdown.cmd" --config "$ptcPkgDir\tsdown.config.ts"
if ($LASTEXITCODE -ne 0) {
    throw "tsdown ptc-runtime-node failed with exit code $LASTEXITCODE"
}
$ptcProcessJs = "$ptcLibDir\process.js"
if (-not (Test-Path $ptcProcessJs) -or (Test-Path "$ptcLibDir\process-entry.js")) {
    throw "PTC worker entrypoint $ptcProcessJs is missing or polluted by raw tsc output"
}
node "$root\scripts\bundle-flat.mjs"
if ($LASTEXITCODE -ne 0) {
    throw "bundle-flat.mjs failed with exit code $LASTEXITCODE"
}
node "$root\scripts\obfuscate-flat-bundle.mjs"
if ($LASTEXITCODE -ne 0) {
    throw "obfuscate-flat-bundle.mjs failed with exit code $LASTEXITCODE"
}

$distDir = "$root\dist"
$flatDir = "$distDir\flat-bundle"
$payloadZip = "$distDir\payload.zip"
if (Test-Path $payloadZip) { Remove-Item -Force $payloadZip }

Push-Location $flatDir
$scoop7z = "$env:USERPROFILE\scoop\shims\7z.exe"
if (Test-Path $scoop7z) {
    Write-Host "Compressing payload with 7-Zip (fast multi-threaded)..." -ForegroundColor Cyan
    & $scoop7z a -tzip -mx=1 -mmt=on -y -bso0 -bsp0 $payloadZip .
} elseif (Get-Command 7z -ErrorAction SilentlyContinue) {
    & 7z a -tzip -mx=1 -mmt=on -y -bso0 -bsp0 $payloadZip .
} else {
    tar.exe -c -a -f $payloadZip *
}
Pop-Location

$zipSizeMB = [math]::Round((Get-Item $payloadZip).Length / 1MB, 2)
Write-Host "✓ Payload archive created: $payloadZip ($zipSizeMB MB)" -ForegroundColor Green

# 5. Assemble SFX Setup.exe
Write-Host "`n[5/5] Assembling standalone Setup.exe..." -ForegroundColor Yellow
$setupExe = "$distDir\Mowan-Agent-Setup.exe"
$harnessSetupExe = "$distDir\Mowan-Harness-Setup.exe"
if (Test-Path $setupExe) { Remove-Item -Force $setupExe }
if (Test-Path $harnessSetupExe) { Remove-Item -Force $harnessSetupExe }

cmd /c "copy /b `"$root\installer\installer-base.exe`" + `"$payloadZip`" `"$setupExe`"" | Out-Null
Copy-Item $setupExe $harnessSetupExe -Force
Remove-Item -Force $payloadZip

$desktop = [Environment]::GetFolderPath("Desktop")
Copy-Item $setupExe "$desktop\Mowan-Agent-Setup.exe" -Force
Copy-Item $harnessSetupExe "$desktop\Mowan-Harness-Setup.exe" -Force

$sub2apiDownloads = "D:\GOWorks\fanzhongli\sub2api\frontend\public\downloads"
if (Test-Path $sub2apiDownloads) {
    Copy-Item $harnessSetupExe "$sub2apiDownloads\Mowan-Harness-Setup.exe" -Force
    Write-Host "✓ Synced to sub2api: $sub2apiDownloads\Mowan-Harness-Setup.exe" -ForegroundColor Green
}

$setupSizeMB = [math]::Round((Get-Item $setupExe).Length / 1MB, 2)

# 安全体积门禁：正常安装包体积在 250MB~350MB 之间。若超过 600MB，必定存在严重文件泄露或递归嵌套打包！
if ($setupSizeMB -gt 600) {
    Write-Host "`n❌ [FATAL] 安装包体积异常膨胀 ($setupSizeMB MB > 600 MB 阈值)！" -ForegroundColor Red
    Write-Host "已触发体积熔断门禁，阻止异常包流向生产与用户更新！" -ForegroundColor Red
    Write-Host "请参考文档 docs/release-packaging-guide.md 排查 apps/web/dist 或 node_modules 中的残留大文件。" -ForegroundColor Yellow
    Pop-Location
    exit 1
}

Write-Host "`n======================================================" -ForegroundColor Green
Write-Host "🎉 Standalone Setup Installer Created Successfully!" -ForegroundColor Green
Write-Host "Output:  $harnessSetupExe" -ForegroundColor Green
Write-Host "Desktop: $desktop\Mowan-Harness-Setup.exe" -ForegroundColor Green
Write-Host "Size:    $setupSizeMB MB" -ForegroundColor Green
Write-Host "======================================================" -ForegroundColor Green

Pop-Location
