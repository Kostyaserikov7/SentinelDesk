function New-DeskTransportRequest($Name, $Key, $Usage) {
    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
        "CN=$Name", $Key, [Security.Cryptography.HashAlgorithmName]::SHA256,
        [Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $ca = $Usage -eq 'CA'
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($ca, $ca, 0, $true))
    $keyUsage = if ($ca) { 'KeyCertSign, CrlSign' } else { 'DigitalSignature' }
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new($keyUsage, $true))
    if (!$ca) {
        $oid = if ($Usage -eq 'Server') { '1.3.6.1.5.5.7.3.1' } else { '1.3.6.1.5.5.7.3.2' }
        $purpose = [Security.Cryptography.OidCollection]::new()
        $null = $purpose.Add([Security.Cryptography.Oid]::new($oid))
        $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($purpose, $true))
    }
    if ($Usage -eq 'Server') {
        $san = [Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
        $san.AddDnsName($Name)
        $request.CertificateExtensions.Add($san.Build())
    }
    return $request
}

function Initialize-DeskTransport([string]$Directory) {
    $transport = Join-Path $Directory 'transport'
    if (Test-Path -LiteralPath $transport -PathType Container) { return }
    $stage = Join-Path $Directory ('transport-' + [Guid]::NewGuid().ToString('N'))
    Initialize-DeskPrivateDir $stage
    $api = Join-Path $stage 'api'
    $proxy = Join-Path $stage 'proxy'
    Initialize-DeskPrivateDir $api
    Initialize-DeskPrivateDir $proxy
    $clock = [DateTimeOffset]::UtcNow
    $start = $clock.AddMinutes(-5)
    $caKey = [Security.Cryptography.RSA]::Create(3072)
    try {
        $caRequest = New-DeskTransportRequest 'SentinelDesk upstream CA' $caKey 'CA'
        $issuer = $caRequest.CreateSelfSigned($start, $clock.AddDays(365))
        try {
            foreach ($target in @($api, $proxy)) {
                $issuer.ExportCertificatePem() | Set-Content -Encoding ascii -LiteralPath (Join-Path $target 'ca.crt')
            }
            $certs = @(
                @{ Name = 'sentineldesk-api.internal'; Usage = 'Server'; Prefix = (Join-Path $api 'server') }
                @{ Name = 'sentineldesk-proxy'; Usage = 'Client'; Prefix = (Join-Path $proxy 'client') }
                @{ Name = 'sentineldesk-health'; Usage = 'Client'; Prefix = (Join-Path $api 'health') }
            )
            foreach ($leaf in $certs) {
                $key = [Security.Cryptography.RSA]::Create(2048)
                try {
                    $request = New-DeskTransportRequest $leaf.Name $key $leaf.Usage
                    $serial = [Security.Cryptography.RandomNumberGenerator]::GetBytes(16)
                    $issued = $request.Create($issuer, $start, $clock.AddDays(90), $serial)
                    try {
                        $issued.ExportCertificatePem() | Set-Content -Encoding ascii -LiteralPath ($leaf.Prefix + '.crt')
                        $file = $leaf.Prefix + '.key'
                        $key.ExportRSAPrivateKeyPem() | Set-Content -Encoding ascii -LiteralPath $file
                        if (!$IsWindows) { [IO.File]::SetUnixFileMode($file, [IO.UnixFileMode]'UserRead, UserWrite') }
                    } finally { $issued.Dispose() }
                } finally { $key.Dispose() }
            }
        } finally { $issuer.Dispose() }
    } finally { $caKey.Dispose() }
    [IO.Directory]::Move($stage, $transport)
}
