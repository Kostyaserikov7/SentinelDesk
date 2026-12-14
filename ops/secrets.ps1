function Get-DeskSecretsDir {
    param([string]$Path = $env:DESK_SECRETS_DIR)
    $repo = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
    if (!$Path) {
        $identity = if ($IsWindows) { $repo.ToUpperInvariant() } else { $repo }
        $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($identity)))
        $Path = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "SentinelDesk/$($hash.Substring(0, 24))"
    }
    $resolved = [IO.Path]::GetFullPath($Path)
    $relative = [IO.Path]::GetRelativePath($repo, $resolved)
    if (![IO.Path]::IsPathRooted($relative) -and $relative -ne '..' -and !$relative.StartsWith('..' + [IO.Path]::DirectorySeparatorChar)) {
        throw 'Хранилище SentinelDesk должно находиться вне дерева проекта.'
    }
    for ($parent = [IO.DirectoryInfo]::new($resolved); $null -ne $parent; $parent = $parent.Parent) {
        if ($parent.Exists -and ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Путь хранилища не должен проходить через ссылку или точку повторного анализа.'
        }
    }
    return $resolved
}

function Initialize-DeskPrivateDir([string]$Path) {
    $directory = [IO.DirectoryInfo]::new($Path)
    if ($IsWindows) {
        $owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
        $acl = [Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($owner)
        $acl.SetAccessRuleProtection($true, $false)
        foreach ($principal in @($owner, $system)) {
            $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
                $principal, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
        }
        if ($directory.Exists) {
            $current = Get-Acl -LiteralPath $Path
            if ($current.GetOwner([Security.Principal.SecurityIdentifier]) -ne $owner -or
                !$current.AreAccessRulesProtected -or @($current.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) |
                    Where-Object { $_.IdentityReference -notin @($owner, $system) }).Count) {
                throw 'Существующее хранилище имеет неожиданные права доступа.'
            }
        } else {
            [IO.FileSystemAclExtensions]::Create($directory, $acl)
        }
    } else {
        $privateMode = [IO.UnixFileMode]'UserRead, UserWrite, UserExecute'
        if (!$directory.Exists) { [IO.Directory]::CreateDirectory($Path, $privateMode) | Out-Null }
        if ([IO.File]::GetUnixFileMode($Path) -ne $privateMode) { throw 'Хранилищу нужны права 0700.' }
    }
}

function Import-DeskEnvironment([string]$Directory) {
    $file = Join-Path $Directory 'environment'
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Сначала запустите ops/initialize.ps1.' }
    if ((Get-Item -LiteralPath $file).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Файл окружения должен быть обычным файлом.' }
    foreach ($line in Get-Content -LiteralPath $file) {
        if ($line -match '^\s*(#.*)?$') { continue }
        if ($line -cnotmatch '^(DESK_DATABASE|DESK_PORT|DEMO_MODE|DB_ROOT_PASSWORD|MIGRATE_PASSWORD|APP_PASSWORD|DB_(?:MAIN|DEMO|TEST)_(?:APP|MIGRATE)_PASSWORD|SESSION_SECRET|TOTP_KEY|TOTP_KEYS|TOTP_ACTIVE_KID|TOTP_READ_LEGACY)=(.*)$') {
            throw 'Неизвестный параметр в файле окружения SentinelDesk.'
        }
        [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
    $env:DESK_TLS_DIR = Join-Path $Directory 'tls'
    $env:APP_TLS_DIR = Join-Path $Directory 'transport/api'
    $env:DESK_PROXY_TLS_DIR = Join-Path $Directory 'transport/proxy'
    $env:DESK_DEMO_DIR = Join-Path $Directory 'demo'
    $env:DESK_DEMO_OUTPUT = Join-Path $env:DESK_DEMO_DIR 'accounts.json'
    $env:DESK_INVITE_OUTPUT = Join-Path $env:DESK_DEMO_DIR 'invitation.json'
    $env:DESK_ADMIN_OUTPUT = Join-Path $env:DESK_DEMO_DIR 'admin-enrollment.json'
}

function Get-DeskDatabasePassword([string]$Database, [ValidateSet('APP','MIGRATE')][string]$Kind) {
    $scope = @{ sentineldesk = 'MAIN'; sentineldesk_demo = 'DEMO'; sentineldesk_test = 'TEST' }[$Database]
    if (!$scope) { throw 'Неизвестная среда PostgreSQL SentinelDesk.' }
    $value = [Environment]::GetEnvironmentVariable("DB_${scope}_${Kind}_PASSWORD")
    if ($value -cnotmatch '^[a-f0-9]{64}$') { throw 'Обновите внешние секреты через ops/initialize.ps1.' }
    return $value
}

function Get-DeskDatabaseUrl([string]$Database, [string]$Kind, [int]$Port, [int]$Limit) {
    $role = if ($Kind -eq 'APP') { 'runtime' } else { 'owner' }
    $password = Get-DeskDatabasePassword $Database $Kind
    return "postgresql://${Database}_${role}:${password}@127.0.0.1:${Port}/${Database}?connection_limit=$Limit"
}
