# OneTask API runner - started at boot by the scheduled task "OneTaskApi" (runs as NETWORK SERVICE).
# Keeps `node dist/index.js` running (restarts it 10 s after any exit) and appends its output to server\logs.
# Config comes from server\.env (loaded by the app itself). IIS proxies https://www.oneinsure.com/onetask/api/* to 127.0.0.1:58200.
$ErrorActionPreference = 'Continue'
$server = Join-Path $PSScriptRoot '..\server' | Resolve-Path
$logs = Join-Path $server 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null
Set-Location $server
$node = 'C:\Program Files\nodejs\node.exe'
while ($true) {
    $log = Join-Path $logs ("api-{0:yyyyMMdd}.log" -f (Get-Date))
    Add-Content -Path $log -Value ("[{0:u}] starting OneTask API" -f (Get-Date)) -Encoding utf8
    # Out-File -Encoding utf8 (not *>>, which writes UTF-16 in Windows PowerShell 5.1).
    & $node 'dist\index.js' 2>&1 | ForEach-Object { "$_" } | Out-File -FilePath $log -Append -Encoding utf8
    Add-Content -Path $log -Value ("[{0:u}] OneTask API exited with code {1}; restarting in 10 s" -f (Get-Date), $LASTEXITCODE) -Encoding utf8
    # Drop logs older than 30 days.
    Get-ChildItem $logs -Filter 'api-*.log' | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | Remove-Item -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 10
}
