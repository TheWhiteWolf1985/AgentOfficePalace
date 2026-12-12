param([Parameter(Mandatory=$true)][string]$CredentialPath, [Parameter(Mandatory=$true)][guid]$Instance)
$ErrorActionPreference = 'Stop'
# Use the OS cryptography module even when a parent process supplied a Core module path.
if ($PSVersionTable.PSEdition -eq 'Desktop') {
    Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
}
try {
    $record = Get-Content -LiteralPath $CredentialPath -Raw | ConvertFrom-Json
    if ($record.instance -ne $Instance.ToString() -or -not ($record.PSObject.Properties.Name -contains 'expires')) { throw 'Invalid credential or instance mismatch' }
    if ($null -ne $record.expires -and ([DateTimeOffset]$record.expires) -le [DateTimeOffset]::UtcNow) { throw 'Expired credential' }
    $secure = ConvertTo-SecureString $record.protectedToken
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $token = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    if ($token -cnotmatch '^[A-Za-z0-9_-]{43}$') { throw 'Invalid credential' }
    @{ Authorization = 'Bearer ' + $token; 'X-AOP-Instance' = $record.instance; 'X-AOP-Contract' = '1' } | ConvertTo-Json -Compress
} catch { [Console]::Error.WriteLine('Accesso Office non disponibile o scaduto. Rinnova la credenziale con Install.ps1.'); exit 1 }
