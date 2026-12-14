param([Parameter(Mandatory)][string]$Email, [string]$SecretsDir = $env:DESK_SECRETS_DIR)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/secrets.ps1"
$directory = Get-DeskSecretsDir $SecretsDir
Import-DeskEnvironment $directory
& node "$PSScriptRoot/demo-code.mjs" $Email $env:DESK_DEMO_OUTPUT
exit $LASTEXITCODE
