param([Parameter(Mandatory)][string]$OutputPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Split-Path -Parent $PSScriptRoot
$staticFiles = @('.dockerignore', '.gitignore', '.npmrc', 'Dockerfile', 'README.md', 'SECURITY.md', 'compose.yaml',
    'package.json', 'package-lock.json', 'openapi.json', 'playwright.config.ts', 'prisma.config.ts', 'tsconfig.json', 'vitest.config.ts')
$sourceDirs = @('backend', 'frontend', 'ops', 'tests')
$extensions = @('.ts', '.js', '.mjs', '.prisma', '.sql', '.toml', '.yaml', '.yml', '.md', '.ps1', '.html', '.css', '.conf')
$blocked = '(^|/)(\.env[^/]*|\.runtime|node_modules|dist|test-results|playwright-report)(/|$)|(^|/)([^/]+\.(key|pem|pfx|p12)|demo-accounts\.json)$'
$secret = '(?im)-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|^\s*(?:DB_ROOT_PASSWORD|DB_(?:MAIN|DEMO|TEST)_(?:APP|MIGRATE)_PASSWORD|(?:DESK_)?(?:MIGRATE|APP)_PASSWORD|SESSION_SECRET|TOTP_KEY)\s*=\s*["'']?[\w+/=-]{32,}'
$output = [IO.Path]::GetFullPath($OutputPath)
$stage = Join-Path (Split-Path -Parent $output) ('.sentineldesk-package-' + [Guid]::NewGuid().ToString('N'))

function Get-PackageSource([string]$Folder) {
    foreach ($item in Get-ChildItem -LiteralPath $Folder -Force) {
        $path = [IO.Path]::GetRelativePath($root, $item.FullName).Replace('\', '/')
        if ($item.Name -eq '.env.example' -and !$item.PSIsContainer) { continue }
        if ($path -match $blocked -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Недопустимый путь в исходниках архива: $path"
        }
        if ($item.PSIsContainer) { Get-PackageSource $item.FullName }
        elseif ($item.Extension -in $extensions) { $item }
    }
}

$files = @(foreach ($name in $staticFiles) { Get-Item -LiteralPath (Join-Path $root $name) })
foreach ($name in $sourceDirs) {
    $directory = Join-Path $root $name
    if (Test-Path -LiteralPath $directory -PathType Container) {
        if ((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Ссылка в исходниках архива: $name"
        }
        $files += @(Get-PackageSource $directory)
    }
}
try {
    $zip = [IO.Compression.ZipFile]::Open($stage, 'Create')
    try {
        foreach ($file in $files | Sort-Object FullName) {
            $name = [IO.Path]::GetRelativePath($root, $file.FullName).Replace('\', '/')
            if ($name -match $blocked -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "Недопустимый путь в исходниках архива: $name"
            }
            if ([IO.File]::ReadAllText($file.FullName) -match $secret) { throw "Обнаружен формат секрета: $name" }
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, "SentinelDesk/$name") | Out-Null
        }
    } finally { $zip.Dispose() }
    $zip = [IO.Compression.ZipFile]::OpenRead($stage)
    try {
        if ($zip.Entries.Count -ne $files.Count) { throw 'Состав архива отличается от набора исходников.' }
        foreach ($entry in $zip.Entries) {
            if ($entry.FullName -match $blocked) { throw "Недопустимый путь в архиве: $($entry.FullName)" }
            $reader = [IO.StreamReader]::new($entry.Open())
            try {
                if ($reader.ReadToEnd() -match $secret) { throw "Обнаружен формат секрета: $($entry.FullName)" }
            } finally { $reader.Dispose() }
        }
    } finally { $zip.Dispose() }
    [IO.File]::Move($stage, $output, $false)
    Write-Output "Архив проверен. Файлов: $($files.Count)."
} finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage }
}
