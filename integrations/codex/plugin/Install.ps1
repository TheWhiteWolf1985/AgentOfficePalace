[CmdletBinding()]
param(
    [string]$Url,
    [guid]$Instance = [guid]::Empty,
    [Security.SecureString]$Token,
    [string]$AccessFile,
    [DateTimeOffset]$Expires = [DateTimeOffset]::UtcNow.AddHours(24),
    [switch]$NoExpiry,
    [string]$Destination = (Join-Path $env:LOCALAPPDATA 'AgentOfficePalace/Codex'),
    [string]$CodexCommand = 'codex'
)
$ErrorActionPreference = 'Stop'
# Use the OS cryptography module even when a parent process supplied a Core module path.
if ($PSVersionTable.PSEdition -eq 'Desktop') {
    Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
}
function Get-OfficeHash([string]$Path) {
    $hash=[Security.Cryptography.SHA256]::Create()
    $stream=[IO.File]::OpenRead($Path)
    try { return ([BitConverter]::ToString($hash.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $hash.Dispose() }
}
function Save-Json([string]$Path, $Value) {
    $temporary = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 12), (New-Object Text.UTF8Encoding($false)))
    if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temporary, $Path, [NullString]::Value) }
    else { [IO.File]::Move($temporary, $Path) }
}
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { throw 'Usa la configurazione manuale descritta nel README per gli altri sistemi.' }
$connectionFile = Join-Path $PSScriptRoot 'connection.json'
if (Test-Path -LiteralPath $connectionFile) {
    $connection = Get-Content -LiteralPath $connectionFile -Raw | ConvertFrom-Json
    if (-not $Url) { $Url = $connection.url }
    if ($Instance -eq [guid]::Empty) { $Instance = [guid]$connection.instance }
}
if ($AccessFile) {
    $access = Get-Content -LiteralPath $AccessFile -Raw | ConvertFrom-Json
    if ($Instance -ne [guid]$access.instance) { throw 'Il file di accesso appartiene a unaltra istanza.' }
    $Token = ConvertTo-SecureString $access.token -AsPlainText -Force
    if (-not ($access.PSObject.Properties.Name -contains 'expires')) { throw 'Il file di accesso non dichiara la scadenza.' }
    $NoExpiry = $null -eq $access.expires
    if (-not $NoExpiry) { $Expires = [DateTimeOffset]$access.expires }
}
$endpoint = [uri]$Url
if (-not $endpoint.IsAbsoluteUri -or $endpoint.Scheme -ne 'https' -or $endpoint.UserInfo -or $endpoint.Query -or $endpoint.Fragment -or $endpoint.AbsolutePath -ne '/mcp' -or $Instance -eq [guid]::Empty) { throw 'Servono URL HTTPS /mcp e identificativo istanza valido.' }
if (-not $NoExpiry -and ($Expires -le [DateTimeOffset]::UtcNow -or $Expires -gt [DateTimeOffset]::UtcNow.AddHours(24).AddMinutes(1))) { throw 'Scadenza della credenziale temporanea non valida (massimo 24 ore).' }
$null = Get-Command $CodexCommand -ErrorAction Stop
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot '.codex-plugin/plugin.json') -Raw | ConvertFrom-Json
$root = [IO.Path]::GetFullPath((Join-Path $Destination $Instance.ToString()))
$plugin = Join-Path $root 'plugins/agent-office-palace'
$private = Join-Path $root 'private'
$marker = Join-Path $root 'installation.json'
if (Test-Path -LiteralPath $root) {
    if (-not (Test-Path -LiteralPath $marker)) { throw 'Destinazione esistente senza inventario Office: scegli un altro percorso.' }
    $existing = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
    if ($existing.instance -ne $Instance.ToString() -or $existing.url -ne $Url) { throw 'Non sovrascrivo la connessione a unaltra istanza.' }
}
$inventory = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'checksums.json') -Raw | ConvertFrom-Json
foreach ($entry in $inventory.files.PSObject.Properties) {
    if ($entry.Name -match '(^/|\\|(^|/)\.\.(/|$)|:)' -or (Get-OfficeHash (Join-Path $PSScriptRoot $entry.Name)) -ne $entry.Value) { throw 'Inventario plugin non valido o file danneggiato.' }
}
if (-not $Token) { $Token = Read-Host 'Token dedicato fornito da Office' -AsSecureString }
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Token)
try { $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer); if ($plain -cnotmatch '^[A-Za-z0-9_-]{43}$') { throw 'Token Office non valido.' } }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer); $plain = $null }
$null = New-Item -ItemType Directory -Force -Path $plugin, $private
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))
if ([Environment]::Version.Major -lt 5) { [IO.Directory]::SetAccessControl($private, $acl) }
else { [IO.FileSystemAclExtensions]::SetAccessControl((New-Object IO.DirectoryInfo($private)), $acl) }
$inventory = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'checksums.json') -Raw | ConvertFrom-Json
foreach ($entry in $inventory.files.PSObject.Properties) {
    $relative = $entry.Name
    if ($relative -match '(^/|\\|(^|/)\.\.(/|$)|:)' ) { throw 'Percorso non valido nellinventario.' }
    $source = Join-Path $PSScriptRoot $relative
    if ((Get-OfficeHash $source) -ne $entry.Value) { throw "File del plugin danneggiato: $relative" }
    $target = Join-Path $plugin $relative
    $null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target)
    Copy-Item -LiteralPath $source -Destination $target -Force
}
$credential = Join-Path $private 'requester.json'
$expiryValue = $null
if (-not $NoExpiry) { $expiryValue = $Expires.ToString('o') }
Save-Json $credential @{ instance=$Instance.ToString(); expires=$expiryValue; protectedToken=($Token | ConvertFrom-SecureString) }
$helper = Join-Path $plugin 'scripts/Get-OfficeHeaders.ps1'
if ($helper.Contains('"') -or $credential.Contains('"')) { throw 'Percorso non supportato.' }
$settings = Get-Content -LiteralPath (Join-Path $plugin '.mcp.json') -Raw | ConvertFrom-Json
$settings.mcpServers.office.url = $Url
$settings.mcpServers.office.PSObject.Properties.Remove('bearer_token_env_var')
$settings.mcpServers.office.PSObject.Properties.Remove('http_headers')
$settings.mcpServers.office | Add-Member -NotePropertyName 'http_headers_helper' -NotePropertyValue ('powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $helper + '" -CredentialPath "' + $credential + '" -Instance ' + $Instance.ToString()) -Force
Save-Json (Join-Path $plugin '.mcp.json') $settings
$marketplaceName = 'agent-office-' + $Instance.ToString('N')
$catalog = Join-Path $root '.agents/plugins'
$null = New-Item -ItemType Directory -Force -Path $catalog
Save-Json (Join-Path $catalog 'marketplace.json') @{name=$marketplaceName;interface=@{displayName='Agent Office Palace'};plugins=@(@{name='agent-office-palace';source=@{source='local';path='./plugins/agent-office-palace'};policy=@{installation='AVAILABLE';authentication='ON_INSTALL'};category='Productivity'})}
Save-Json $marker @{instance=$Instance.ToString();url=$Url;version=$manifest.version;marketplace=$marketplaceName}
& $CodexCommand plugin marketplace add $root --json
if ($LASTEXITCODE) { throw 'Registrazione marketplace non riuscita; nessun token e stato stampato.' }
& $CodexCommand plugin add ('agent-office-palace@'+$marketplaceName) --json
if ($LASTEXITCODE) { throw 'Installazione plugin non riuscita.' }
Write-Output 'Plugin installato. Riavvia Codex e apri una nuova chat. Il certificato HTTPS dellistanza deve essere attendibile sul client.'
