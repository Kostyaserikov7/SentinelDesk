param([switch]$Demo, [ValidateRange(1,65535)][int]$Port = 9443, [string]$SecretsDir = $env:DESK_SECRETS_DIR)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/secrets.ps1"
. "$PSScriptRoot/proxy-tls.ps1"
$directory = Get-DeskSecretsDir $SecretsDir
$tls = Join-Path $directory 'tls'
Initialize-DeskPrivateDir $directory
Initialize-DeskPrivateDir $tls
Initialize-DeskPrivateDir (Join-Path $directory 'demo')
Initialize-DeskTransport $directory

$certPath = Join-Path $tls 'server.crt'
$keyPath = Join-Path $tls 'server.key'
$reissue = !(Test-Path -LiteralPath $certPath) -or !(Test-Path -LiteralPath $keyPath)
if (!$reissue) {
    $present = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem((Get-Content -Raw -LiteralPath $certPath))
    try {
        $reissue = $present.GetNameInfo('DnsName', $false) -ne 'sentineldesk.localhost' -or
            $present.NotAfter -le (Get-Date).AddDays(7)
    } finally { $present.Dispose() }
}
if ($reissue) {
    $rsa = [System.Security.Cryptography.RSA]::Create(2048)
    try {
        $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
            'CN=sentineldesk.localhost', $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256,
            [System.Security.Cryptography.RSASignaturePadding]::Pkcs1
        )
        $san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
        $san.AddDnsName('sentineldesk.localhost')
        $san.AddDnsName('localhost')
        $san.AddIpAddress([System.Net.IPAddress]::Loopback)
        $san.AddIpAddress([System.Net.IPAddress]::IPv6Loopback)
        $request.CertificateExtensions.Add($san.Build())
        $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false, $false, 0, $true))
        $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new('DigitalSignature, KeyEncipherment', $true))
        $purpose = [Security.Cryptography.OidCollection]::new()
        $null = $purpose.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
        $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($purpose, $true))
        $cert = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(90))
        try {
            if ((Test-Path -LiteralPath $certPath) -or (Test-Path -LiteralPath $keyPath)) {
                $previous = Join-Path $directory ('tls-previous-' + [Guid]::NewGuid().ToString('N'))
                Initialize-DeskPrivateDir $previous
                foreach ($old in @($certPath, $keyPath)) {
                    if (Test-Path -LiteralPath $old) { Move-Item -LiteralPath $old -Destination $previous }
                }
            }
            $cert.ExportCertificatePem() | Set-Content -Encoding ascii -LiteralPath $certPath
            $rsa.ExportRSAPrivateKeyPem() | Set-Content -Encoding ascii -LiteralPath $keyPath
            if (!$IsWindows) { [IO.File]::SetUnixFileMode($keyPath, [IO.UnixFileMode]'UserRead, UserWrite') }
        } finally { $cert.Dispose() }
    } finally { $rsa.Dispose() }
}

$envFile = Join-Path $directory 'environment'
function New-Hex { [Convert]::ToHexString([System.Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant() }
function New-DatabaseRoleSettings($existing) {
    foreach ($scope in @('MAIN','DEMO','TEST')) {
        foreach ($kind in @('APP','MIGRATE')) {
            $setting = "DB_${scope}_${kind}_PASSWORD"
            if ($existing -cnotmatch "(?m)^${setting}=") { "$setting=$(New-Hex)" }
        }
    }
}
if (Test-Path -LiteralPath $envFile) {
    if ((Get-Item -LiteralPath $envFile).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Файл окружения должен быть обычным файлом.' }
    $existing = Get-Content -Raw -LiteralPath $envFile
    $additional = @(New-DatabaseRoleSettings $existing)
    if ($additional.Count) {
        $stagedEnv = Join-Path $directory ('environment-' + [Guid]::NewGuid().ToString('N'))
        try {
            $existing.TrimEnd() + "`n" + ($additional -join "`n") + "`n" | Set-Content -NoNewline -Encoding ascii -LiteralPath $stagedEnv
            if (!$IsWindows) { [IO.File]::SetUnixFileMode($stagedEnv, [IO.UnixFileMode]'UserRead, UserWrite') }
            [IO.File]::Move($stagedEnv, $envFile, $true)
        } finally {
            if (Test-Path -LiteralPath $stagedEnv) { Remove-Item -LiteralPath $stagedEnv }
        }
    }
    Write-Output 'Внешняя конфигурация и TLS готовы.'
    exit 0
}
$database = if ($Demo) { 'sentineldesk_demo' } else { 'sentineldesk' }
@(
    "DESK_DATABASE=$database"
    "DESK_PORT=$Port"
    "DEMO_MODE=$($Demo.IsPresent.ToString().ToLowerInvariant())"
    "DB_ROOT_PASSWORD=$(New-Hex)"
    (New-DatabaseRoleSettings '')
    "SESSION_SECRET=$(New-Hex)"
    "TOTP_KEY=$(New-Hex)"
    "TOTP_READ_LEGACY=false"
) | Set-Content -Encoding ascii -LiteralPath $envFile
if (!$IsWindows) {
    foreach ($file in @($envFile, (Join-Path $tls 'server.key'))) {
        [IO.File]::SetUnixFileMode($file, [IO.UnixFileMode]'UserRead, UserWrite')
    }
}
Write-Output "Созданы параметры среды и локальный сертификат TLS в $directory."
