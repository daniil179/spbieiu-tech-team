$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
try {
 if (-not (Get-Command node -ErrorAction SilentlyContinue)) {throw 'Install Node.js 24 LTS, then reopen this launcher.'}
 $nodeVersion=node -p 'process.versions.node.split(".")[0]'
 if ($nodeVersion -ne '24') {throw 'This project requires Node.js 24 LTS.'}
 if (-not (Test-Path -LiteralPath '.env')) {
  Copy-Item -LiteralPath '.env.example' -Destination '.env'
  throw 'Created .env. Set IDEAS_DATABASE_URL and CORE_DATABASE_URL to TWO separate empty PostgreSQL databases, then run again. See docs/WINDOWS.md.'
 }
 if (-not (Test-Path -LiteralPath '.venv/Scripts/python.exe')) {
  if (-not (Get-Command py -ErrorAction SilentlyContinue)) {throw 'Install Python 3.12 with the Python launcher.'}
  & py -3.12 -m venv .venv
  if ($LASTEXITCODE -ne 0) {throw 'Python 3.12 environment creation failed.'}
 }
 if (-not (Test-Path -LiteralPath '.venv/dependencies-ready')) {
  & .venv/Scripts/python.exe -m pip install -r requirements-lock.txt
  if ($LASTEXITCODE -ne 0) {throw 'Python dependencies could not be installed.'}
  New-Item -ItemType File -Path '.venv/dependencies-ready' -Force | Out-Null
 }
 if (-not (Test-Path -LiteralPath 'node_modules/.package-lock.json')) {
  & npm.cmd ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {throw 'npm ci failed.'}
 }
 & npm.cmd run build
 if ($LASTEXITCODE -ne 0) {throw 'The interface build failed.'}
 $servicePorts = node --env-file=.env -p 'JSON.stringify([Number(process.env.PORT||3000),Number(process.env.CORE_PORT||8000),Number(process.env.IDEAS_PORT||8093)])' | ConvertFrom-Json
 if ($LASTEXITCODE -ne 0) {throw 'Cannot read local port settings.'}
 foreach ($servicePort in $servicePorts) {
  $client=New-Object Net.Sockets.TcpClient
  try {
   try {$client.Connect('127.0.0.1',$servicePort);$busy=$true} catch {$busy=$false}
   if ($busy) {throw "Port $servicePort is occupied. Close only the previous instance of this project and retry."}
  } finally {$client.Dispose()}
 }
 Write-Host "Open http://127.0.0.1:$($servicePorts[0]) after all servers start. Ctrl+C stops this instance."
 Write-Host 'Demo login details: .data/demo-accounts.txt; administrator: .data/admin-account.txt'
 & node scripts/start-unified.mjs
 if ($LASTEXITCODE -ne 0) {throw 'Startup failed. Read the error above. Configuration values and passwords must not be posted publicly.'}
} catch {Write-Host $_.Exception.Message -ForegroundColor Red;exit 1}
