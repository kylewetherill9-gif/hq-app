# Removes the HQ app from this PC: its background server, its shortcuts, the nightly swipe run and the hq command (if it
# points here). Your files, settings, database and content folder stay untouched.
#   powershell -ExecutionPolicy Bypass -File uninstall.ps1
Set-Location -LiteralPath $PSScriptRoot
[Console]::OutputEncoding = [Text.Encoding]::UTF8
& node app\hq\windows\install.mjs --uninstall
exit $LASTEXITCODE
