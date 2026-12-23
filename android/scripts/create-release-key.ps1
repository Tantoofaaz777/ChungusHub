# Creates the signing key for the release APK, once, outside the repository.
$ErrorActionPreference = 'Stop'
$folder = Join-Path $HOME '.chungus'
$store = Join-Path $folder 'release.jks'
$properties = Join-Path $folder 'release.properties'
if (Test-Path $store) { throw "A key already exists at $store. It was left untouched." }

$keytool = @(
    $(if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' })
    (Get-ChildItem (Join-Path $HOME '.jdks\*\bin\keytool.exe') -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
    'C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe'
) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $keytool) { throw 'keytool was not found. Install a JDK or set JAVA_HOME.' }

function Read-Password($prompt) { [System.Net.NetworkCredential]::new('', (Read-Host $prompt -AsSecureString)).Password }
$password = Read-Password 'Choose a password for the key (6+ letters and numbers)'
if ($password -notmatch '^[A-Za-z0-9]{6,}$') { throw 'Use at least 6 characters, only letters and numbers.' }
if ($password -cne (Read-Password 'Type it again')) { throw 'The passwords do not match.' }

New-Item -ItemType Directory -Force $folder | Out-Null
$env:CHUNGUS_KEY_PASSWORD = $password
try {
    & $keytool -genkeypair -keystore $store -storetype PKCS12 -alias chungus -keyalg RSA -keysize 4096 `
        -validity 10000 -dname 'CN=Chungus' -storepass:env CHUNGUS_KEY_PASSWORD
    if ($LASTEXITCODE -ne 0) { throw 'keytool could not create the key.' }
} finally { Remove-Item Env:CHUNGUS_KEY_PASSWORD }
Set-Content $properties "storeFile=$($store.Replace('\', '/'))`npassword=$password"
Write-Host "Key created in $folder. Back up that folder and the password somewhere else."
