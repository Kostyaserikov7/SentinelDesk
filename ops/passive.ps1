param([Parameter(Mandatory)][string]$JarPath, [ValidatePattern('^[a-zA-Z0-9_-]+\.json$')][string]$ReportName = 'zap-passive.json')
$ErrorActionPreference = 'Stop'
$jar = (Resolve-Path -LiteralPath $JarPath).Path
$root = Split-Path -Parent $PSScriptRoot
$zapHome = (New-Item -ItemType Directory -Force -Path (Join-Path $root '.runtime/zap')).FullName
$reportDir = (New-Item -ItemType Directory -Force -Path (Join-Path $root 'reports')).FullName.Replace('\', '/')
$plan = Join-Path $zapHome 'zap-passive.yaml'
(Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'zap-passive.yaml')).
    Replace('reportDir: "reports"', ('reportDir: "{0}"' -f $reportDir)).
    Replace('reportFile: "zap-passive.json"', ('reportFile: "{0}"' -f $ReportName)) |
    Set-Content -Encoding utf8 -LiteralPath $plan
& java '-Djava.net.preferIPv4Stack=true' -jar $jar -cmd -dir $zapHome -host 127.0.0.1 -port 8890 -config mode=safe -autorun $plan
exit $LASTEXITCODE
