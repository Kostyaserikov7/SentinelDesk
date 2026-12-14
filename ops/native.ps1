param(
    [ValidateSet('database','start','api','stop')][string]$Action = 'start',
    [Parameter(Mandatory)][string]$PgBin,
    [Parameter(Mandatory)][string]$NginxHome,
    [string]$StateDir,
    [int]$PgPort = 55432,
    [int]$ApiPort = 3080,
    [string]$SecretsDir = $env:DESK_SECRETS_DIR
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. "$PSScriptRoot/secrets.ps1"
$secrets = Get-DeskSecretsDir $SecretsDir
if (!$StateDir) { $StateDir = Join-Path $root '.runtime/native' }
$state = (New-Item -ItemType Directory -Force -Path $StateDir).FullName
$logs = (New-Item -ItemType Directory -Force -Path (Join-Path $state 'logs')).FullName
Get-ChildItem -LiteralPath $logs -File -Filter '*.log' | Where-Object LastWriteTimeUtc -LT ([DateTime]::UtcNow.AddDays(-7)) |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName }
$pgctl = Join-Path (Resolve-Path -LiteralPath $PgBin) 'pg_ctl.exe'
$initdb = Join-Path (Resolve-Path -LiteralPath $PgBin) 'initdb.exe'
$nginx = Join-Path (Resolve-Path -LiteralPath $NginxHome) 'nginx.exe'
$pgData = Join-Path $state 'pgdata'
$apiPid = Join-Path $state 'api.pid'
$config = Join-Path $state 'nginx.conf'
$nginxPid = Join-Path $state 'nginx.pid'
$prefix = (Resolve-Path -LiteralPath $NginxHome).Path.Replace('\', '/') + '/'
$date = Get-Date -Format yyyy-MM-dd

function Assert-Exit { if ($LASTEXITCODE -ne 0) { throw "Команда завершилась с кодом $LASTEXITCODE." } }
function Stop-Api {
    if (!(Test-Path -LiteralPath $apiPid)) { return }
    $previous = [int](Get-Content -LiteralPath $apiPid)
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$previous" -ErrorAction SilentlyContinue
    if ($process.Name -eq 'node.exe' -and $process.CommandLine.Contains($root) -and $process.CommandLine.Contains('server.js')) {
        Stop-Process -Id $previous
        Wait-Process -Id $previous -Timeout 10 -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $apiPid
}

if ($Action -eq 'stop') {
    $running = 0
    if ((Test-Path -LiteralPath $nginxPid) -and [int]::TryParse((Get-Content -Raw -LiteralPath $nginxPid), [ref]$running) -and
        ((Get-Process -Id $running -ErrorAction SilentlyContinue).ProcessName -eq 'nginx')) {
        & $nginx -p $prefix -c $config -s quit
    }
    Stop-Api
    if (Test-Path -LiteralPath (Join-Path $pgData 'postmaster.pid')) {
        & $pgctl stop -D $pgData -m fast -w
        Assert-Exit
    }
    exit 0
}

Import-DeskEnvironment $secrets
$env:DESK_PG_PORT = [string]$PgPort
$env:PUBLIC_ORIGIN = "https://sentineldesk.localhost:$($env:DESK_PORT)"
$env:APP_HOST = '127.0.0.1'
$env:APP_PORT = [string]$ApiPort
$env:APP_PROXY_IP = '127.0.0.1'
$env:DATABASE_URL = Get-DeskDatabaseUrl $env:DESK_DATABASE APP $PgPort 8
$env:MIGRATION_DATABASE_URL = Get-DeskDatabaseUrl $env:DESK_DATABASE MIGRATE $PgPort 3
$env:TEST_MIGRATION_DATABASE_URL = Get-DeskDatabaseUrl sentineldesk_test MIGRATE $PgPort 3
$env:TECH_LOG_DIR = $logs

if ($Action -ne 'api') {
    if (!(Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION'))) {
        $pwFile = Join-Path $secrets ("pg-init-" + [Guid]::NewGuid().ToString('N'))
        $env:DB_ROOT_PASSWORD | Set-Content -Encoding ascii -LiteralPath $pwFile
        try {
            & $initdb -D $pgData -U postgres --encoding=UTF8 --locale=C --auth=scram-sha-256 "--pwfile=$pwFile"
            Assert-Exit
        } finally { Remove-Item -LiteralPath $pwFile }
    }
    & $pgctl status -D $pgData
    if ($LASTEXITCODE -ne 0) {
        $pgOptions = "-h 127.0.0.1 -p $PgPort -c max_connections=48 -c shared_buffers=64MB -c log_statement=none -c log_min_error_statement=panic -c log_error_verbosity=terse"
        & $pgctl start -D $pgData -l (Join-Path $logs "postgres-$date.log") -o $pgOptions -w
        Assert-Exit
    }
    & node (Join-Path $PSScriptRoot 'provision-db.mjs')
    Assert-Exit
    Push-Location $root
    try {
        $appDatabase = $env:DATABASE_URL
        $env:DATABASE_URL = $env:MIGRATION_DATABASE_URL
        npm run migrate
        Assert-Exit
        $env:DATABASE_URL = $env:TEST_MIGRATION_DATABASE_URL
        npm run migrate
        Assert-Exit
        $env:DATABASE_URL = $appDatabase
    } finally { Pop-Location }
}
if ($Action -eq 'database') { exit 0 }

Stop-Api
$server = Join-Path $root 'dist/backend/src/server.js'
$childId = & node (Join-Path $PSScriptRoot 'native-api.mjs') $server $root (Join-Path $logs "api-$date.log") (Join-Path $logs "api-error-$date.log")
Assert-Exit
$backend = Get-Process -Id ([int]$childId)
$backend.Id | Set-Content -Encoding ascii -LiteralPath $apiPid
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    try {
        & node (Join-Path $PSScriptRoot 'health.mjs')
        if ($LASTEXITCODE -eq 0) { break }
    } catch {
        if ($backend.HasExited -or $attempt -eq 29) { throw "API недоступен. Проверьте $logs." }
    }
    if ($backend.HasExited -or $attempt -eq 29) { throw "API недоступен. Проверьте $logs." }
    Start-Sleep -Milliseconds 250
}

if ($Action -eq 'api') { exit 0 }
$front = (Join-Path $root 'frontend').Replace('\', '/')
$tls = $env:DESK_TLS_DIR.Replace('\', '/')
$proxyTls = $env:DESK_PROXY_TLS_DIR.Replace('\', '/')
$pidPath = $nginxPid.Replace('\', '/')
$content = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'nginx.conf') -Raw).
    Replace('pid /tmp/sentineldesk-nginx.pid;', ('pid "{0}";' -f $pidPath)).
    Replace('listen 8443 ssl;', "listen 127.0.0.1:$($env:DESK_PORT) ssl;").
    Replace('/srv/frontend;', ('"{0}";' -f $front)).Replace('tls/server.', "$tls/server.").
    Replace('backend:3080', "127.0.0.1:$ApiPort").Replace('upstream/', "$proxyTls/")
$content = $content -replace '((?:proxy_)?ssl_(?:trusted_)?certificate(?:_key)?\s+)([^;]+);', '$1"$2";'
$content | Set-Content -Encoding utf8 -LiteralPath $config
$knownNginx = 0
$nginxRunning = (Test-Path -LiteralPath $nginxPid) -and
    [int]::TryParse((Get-Content -Raw -LiteralPath $nginxPid), [ref]$knownNginx) -and
    ((Get-Process -Id $knownNginx -ErrorAction SilentlyContinue).ProcessName -eq 'nginx')
& $nginx -p $prefix -c $config -t
Assert-Exit
if ($nginxRunning) {
    & $nginx -p $prefix -c $config -s reload
    Assert-Exit
} else {
    Start-Process -FilePath $nginx -ArgumentList ('-p "{0}" -c "{1}"' -f $prefix, $config) -WindowStyle Hidden
}
for ($attempt = 0; $attempt -lt 40; $attempt++) {
    & curl.exe --cacert (Join-Path $env:DESK_TLS_DIR 'server.crt') -fsS --max-time 2 -o NUL "https://sentineldesk.localhost:$($env:DESK_PORT)/login" 2>$null
    if ($LASTEXITCODE -eq 0) {
        Write-Output $env:PUBLIC_ORIGIN
        exit 0
    }
    Start-Sleep -Milliseconds 250
}
throw "Nginx недоступен. Проверьте конфигурацию $config."
