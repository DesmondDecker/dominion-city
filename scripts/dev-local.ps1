$ErrorActionPreference = 'Stop'

$repositoryRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$mongoPort = 27017
$mongoUri = "mongodb://127.0.0.1:$mongoPort/dominion-city"
$dataDirectory = Join-Path $env:LOCALAPPDATA 'DominionCity\mongodb\dev-data'
$logDirectory = Join-Path $env:LOCALAPPDATA 'DominionCity\mongodb\logs'
$cachedMongo = Join-Path $env:USERPROFILE '.cache\mongodb-binaries\mongod-x64-win32-5.0.19.exe'

function Test-TcpPort {
  param([int]$Port)

  $client = [System.Net.Sockets.TcpClient]::new()
  try {
    $connection = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    if (-not $connection.AsyncWaitHandle.WaitOne(500)) {
      return $false
    }
    $client.EndConnect($connection)
    return $true
  } catch {
    return $false
  } finally {
    $client.Dispose()
  }
}

if (-not (Test-TcpPort -Port $mongoPort)) {
  $mongoCommand = Get-Command mongod -ErrorAction SilentlyContinue
  if (Test-Path $cachedMongo) {
    $mongoExecutable = $cachedMongo
  } elseif ($mongoCommand) {
    $mongoExecutable = $mongoCommand.Source
  } else {
    throw "MongoDB is not listening on port $mongoPort and no local mongod binary was found. Install MongoDB Community Server or run this after the backend test setup has downloaded it."
  }

  New-Item -ItemType Directory -Force -Path $dataDirectory, $logDirectory | Out-Null
  $mongoLog = Join-Path $logDirectory 'mongod-dev.log'
  $mongoErrorLog = Join-Path $logDirectory 'mongod-dev-error.log'
  Start-Process `
    -FilePath $mongoExecutable `
    -ArgumentList @('--dbpath', "`"$dataDirectory`"", '--bind_ip', '127.0.0.1', '--port', "$mongoPort", '--quiet') `
    -WorkingDirectory $repositoryRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $mongoLog `
    -RedirectStandardError $mongoErrorLog | Out-Null

  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if (Test-TcpPort -Port $mongoPort) {
      $ready = $true
      break
    }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) {
    throw "Local MongoDB did not start. Check $mongoErrorLog."
  }
}

$previousMongoUri = $env:MONGODB_URI
try {
  $env:MONGODB_URI = $mongoUri
  Write-Host "Using local development database: $mongoUri"
  Write-Host "Local database files: $dataDirectory"
  Set-Location $repositoryRoot
  netlify dev
} finally {
  $env:MONGODB_URI = $previousMongoUri
}
