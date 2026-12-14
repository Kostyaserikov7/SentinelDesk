param([Parameter(Mandatory)][string]$WorkDir)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. "$root/ops/secrets.ps1"
$workspace = Get-DeskSecretsDir $WorkDir
$stage = Join-Path $workspace ("sentineldesk-packaging-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$initial = Join-Path $stage 'initial.zip'
& pwsh -NoProfile -File "$root/ops/package.ps1" -OutputPath $initial
if ($LASTEXITCODE) { throw 'Первичная упаковка не прошла.' }
Expand-Archive -LiteralPath $initial -DestinationPath $stage
$fixture = Join-Path $stage 'SentinelDesk'
New-Item -ItemType Directory -Path "$fixture/.runtime" | Out-Null
Set-Content -LiteralPath "$fixture/.env" -Value 'PACKAGING_TEST_VALUE=example'
Set-Content -LiteralPath "$fixture/backend/.env.example" -Value 'PACKAGING_TEST_VALUE=example'
Set-Content -LiteralPath "$fixture/.runtime/demo-accounts.json" -Value '[]'
$checked = Join-Path $stage 'checked.zip'
& pwsh -NoProfile -File "$fixture/ops/package.ps1" -OutputPath $checked
if ($LASTEXITCODE) { throw 'Упаковка не отделила локальные файлы.' }
$archive = [IO.Compression.ZipFile]::OpenRead($checked)
try {
    foreach ($required in @('SentinelDesk/compose.yaml', 'SentinelDesk/openapi.json', 'SentinelDesk/ops/nginx.conf', 'SentinelDesk/frontend/index.html')) {
        if (!$archive.GetEntry($required)) { throw "Отсутствует обязательный файл: $required" }
    }
    if (@($archive.Entries | Where-Object FullName -Match '(^|/)(\.env[^/]*|\.runtime)(/|$)').Count) {
        throw 'Локальные файлы попали в архив.'
    }
    $reader = [IO.StreamReader]::new($archive.GetEntry('SentinelDesk/README.md').Open())
    try { $readme = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $missing = foreach ($link in [regex]::Matches($readme, '\]\(([^)#?\s]+)')) {
        $target = $link.Groups[1].Value
        if ($target -match '^[a-zA-Z][a-zA-Z0-9+.-]*:') { continue }
        $path = 'SentinelDesk/' + $target.TrimEnd('/')
        if (!$archive.GetEntry($path) -and !($archive.Entries.FullName.Where({
            $_.StartsWith("$path/", [StringComparison]::Ordinal)
        }, 'First'))) { $target }
    }
    if ($missing) { throw "Недоступные ссылки README в архиве: $($missing -join ', ')" }
} finally { $archive.Dispose() }
Set-Content -LiteralPath "$fixture/backend/fixture.ts" -Value ("// " + '-----BEGIN' + ' PRIVATE KEY-----')
$rejected = Join-Path $stage 'rejected.zip'
& pwsh -NoProfile -File "$fixture/ops/package.ps1" -OutputPath $rejected 2>&1 | Out-Null
if (!$LASTEXITCODE -or (Test-Path -LiteralPath $rejected)) { throw 'Проверка содержимого пропустила маркер приватного ключа.' }
Write-Output 'Локальные файлы исключены. Архив с признаком приватного ключа отклонён.'
Set-Content -LiteralPath "$fixture/backend/fixture.ts" -Value ('DB_DEMO_APP_PASSWORD=' + ('a' * 64))
& pwsh -NoProfile -File "$fixture/ops/package.ps1" -OutputPath $rejected 2>&1 | Out-Null
if (!$LASTEXITCODE -or (Test-Path -LiteralPath $rejected)) { throw 'Проверка содержимого пропустила пароль отдельной роли БД.' }
