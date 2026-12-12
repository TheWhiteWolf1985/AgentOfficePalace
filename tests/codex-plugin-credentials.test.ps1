param([Parameter(Mandatory=$true)][string]$PackageZip)
$ErrorActionPreference='Stop'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
Add-Type -AssemblyName System.IO.Compression.FileSystem
$id=[guid]::NewGuid().ToString('N')
$tempRoot=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$root=Join-Path $tempRoot ('aop-plugin-credentials-'+$id)
$null=New-Item -ItemType Directory -Path $root
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))
Set-Acl -LiteralPath $root -AclObject $acl
$checks=0
function Check($Condition,[string]$Message){if(-not $Condition){throw $Message};$script:checks++}
function JsonFile([string]$File,$Value){[IO.File]::WriteAllText($File,($Value|ConvertTo-Json -Depth 10),(New-Object Text.UTF8Encoding($false)))}
function RunPs([string]$File,[string[]]$Arguments){
 $start=New-Object Diagnostics.ProcessStartInfo
 $start.FileName=Join-Path $PSHOME 'powershell.exe'
 $all=@('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$File)+$Arguments
 $start.Arguments=($all|ForEach-Object {'"'+$_.Replace('"','\"')+'"'}) -join ' '
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $p=[Diagnostics.Process]::Start($start);$out=$p.StandardOutput.ReadToEndAsync();$err=$p.StandardError.ReadToEndAsync()
 if(-not $p.WaitForExit(30000)){$p.Kill();throw 'Own fixture process timed out'}
 $result=@{code=$p.ExitCode;output=$out.GetAwaiter().GetResult();error=$err.GetAwaiter().GetResult()};$p.Dispose();return $result
}
try{
 [IO.Compression.ZipFile]::ExtractToDirectory([IO.Path]::GetFullPath($PackageZip),$root)
 $plugin=Join-Path $root 'agent-office-palace';$installer=Join-Path $plugin 'Install.ps1';$helper=Join-Path $plugin 'scripts/Get-OfficeHeaders.ps1'
 $fake=Join-Path $root 'fake-codex.ps1';[IO.File]::WriteAllText($fake,'$global:LASTEXITCODE=0; Write-Output ''{}''')
 $instance='11111111-2222-4333-8444-555555555555';$access=Join-Path $root 'access.json';$destination=Join-Path $root 'qa destination'
 $inputRecord=@{instance=$instance;token=('A'*43);expires=$null};JsonFile $access $inputRecord
 $args=@('-Url','https://office.invalid/mcp','-Instance',$instance,'-AccessFile',$access,'-Destination',$destination,'-CodexCommand',$fake)
 $installed=RunPs $installer $args;Check ($installed.code -eq 0) 'Persistent credential installer failed'
 $credential=Join-Path $destination ($instance+'/private/requester.json')
 $record=Get-Content -LiteralPath $credential -Raw|ConvertFrom-Json
 Check ($record.PSObject.Properties.Name -contains 'expires') 'Expiry field missing from installed record'
 Check ($null -eq $record.expires) 'Persistent expiry must remain explicit null'
 Check (-not ((Get-Content -LiteralPath $credential -Raw).Contains('A'*43))) 'Synthetic token must be DPAPI protected'
 $r=RunPs $helper @('-CredentialPath',$credential,'-Instance',$instance);Check ($r.code -eq 0) 'Persistent header helper failed'
 $headers=$r.output|ConvertFrom-Json;Check ($headers.Authorization -eq ('Bearer '+('A'*43))) 'Header token differs'
 Check ($headers.'X-AOP-Instance' -eq $instance -and $headers.'X-AOP-Contract' -eq '1') 'Instance/contract changed'
 $before=[IO.File]::ReadAllBytes($credential)
 $inputRecord.Remove('expires');JsonFile $access $inputRecord;$r=RunPs $installer $args
 Check ($r.code -ne 0) 'Omitted expiry must not become persistent'
 Check ([Convert]::ToBase64String($before) -eq [Convert]::ToBase64String([IO.File]::ReadAllBytes($credential))) 'Rejected install changed existing credential'
 $inputRecord.expires=[DateTimeOffset]::UtcNow.AddMinutes(-5).ToString('o');JsonFile $access $inputRecord;$r=RunPs $installer $args
 Check ($r.code -ne 0) 'Expired finite credential was accepted'
 $inputRecord.expires=[DateTimeOffset]::UtcNow.AddHours(1).ToString('o');JsonFile $access $inputRecord;$r=RunPs $installer $args
 Check ($r.code -eq 0) 'Valid bounded credential installer failed'
 $r=RunPs $helper @('-CredentialPath',$credential,'-Instance',$instance);Check ($r.code -eq 0) 'Bounded header helper failed'
 $saved=Get-Content -LiteralPath $credential -Raw|ConvertFrom-Json
 foreach($value in @('never','',([DateTimeOffset]::UtcNow.AddMinutes(-5).ToString('o')))){
  $saved.expires=$value;JsonFile $credential $saved;$r=RunPs $helper @('-CredentialPath',$credential,'-Instance',$instance)
  Check ($r.code -ne 0 -and [string]::IsNullOrWhiteSpace($r.output)) 'Invalid/expired helper credential returned headers'
 }
 $saved.PSObject.Properties.Remove('expires');JsonFile $credential $saved;$r=RunPs $helper @('-CredentialPath',$credential,'-Instance',$instance)
 Check ($r.code -ne 0) 'Missing helper expiry became persistent'
 $inputRecord.expires=$null;JsonFile $access $inputRecord;$r=RunPs $installer $args;Check ($r.code -eq 0) 'Persistent reinstall failed'
 $r=RunPs $helper @('-CredentialPath',$credential,'-Instance','aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');Check ($r.code -ne 0) 'Wrong instance was accepted'
 Write-Output ('PASS: '+$checks+' installer/DPAPI/expiry/instance checks; no Codex profile or network modified')
}finally{
 $resolved=[IO.Path]::GetFullPath($root)
 if([IO.Path]::GetDirectoryName($resolved).TrimEnd('\') -ne $tempRoot.TrimEnd('\') -or [IO.Path]::GetFileName($resolved) -ne ('aop-plugin-credentials-'+$id)){throw 'Refusing fixture cleanup outside its verified root'}
 if(Test-Path -LiteralPath $resolved){Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction Stop}
}
