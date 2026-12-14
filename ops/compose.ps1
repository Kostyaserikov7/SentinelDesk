[CmdletBinding(PositionalBinding = $false)]
param(
    [string]$SecretsDir = $env:DESK_SECRETS_DIR,
    [Parameter(ValueFromRemainingArguments)][string[]]$ComposeArgs
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/secrets.ps1"
$directory = Get-DeskSecretsDir $SecretsDir
Import-DeskEnvironment $directory
$env:DESK_APP_PASSWORD = Get-DeskDatabasePassword $env:DESK_DATABASE APP
$env:DESK_MIGRATE_PASSWORD = Get-DeskDatabasePassword $env:DESK_DATABASE MIGRATE
if (!$IsWindows -and !$env:DESK_HOST_UID -and !$env:DESK_HOST_GID) {
    $hostUser = & id -u
    $hostGroup = & id -g
    if ($hostUser -ne '0') {
        $env:DESK_HOST_UID = $hostUser
        $env:DESK_HOST_GID = $hostGroup
    }
}
foreach ($accountId in @($env:DESK_HOST_UID, $env:DESK_HOST_GID)) {
    if ($accountId -and $accountId -notmatch '^[1-9][0-9]{0,8}$') {
        throw 'Для контейнеров используйте числовые UID и GID непривилегированного пользователя.'
    }
}
$root = Split-Path -Parent $PSScriptRoot
& docker compose --env-file (Join-Path $directory 'environment') --project-directory $root @ComposeArgs
exit $LASTEXITCODE
