param(
	[string]$Go = "",
	[switch]$SkipTests
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $root

if (-not $Go) {
	$bundled = Join-Path $root "tools\go\bin\go.exe"
	if (Test-Path -LiteralPath $bundled) {
		$Go = $bundled
	} else {
		$Go = "go"
	}
}
if (-not (Test-Path -LiteralPath $Go) -and $Go -ne "go") {
	throw "Go toolchain not found: $Go"
}

$env:GOTOOLCHAIN = "local"
$env:CGO_ENABLED = "0"
foreach ($name in @("GOOS", "GOARCH", "GOARM", "GOMIPS", "GOMIPS64")) {
	Remove-Item "Env:$name" -ErrorAction SilentlyContinue
}

Write-Host "Using Go: $Go"
& $Go version
if ($LASTEXITCODE -ne 0) { throw "go version failed" }

if (-not $SkipTests) {
	Write-Host "Running Go unit tests..."
	& $Go test .
	if ($LASTEXITCODE -ne 0) { throw "go test failed" }
}

$release = Join-Path $root "release"
$stageRoot = Join-Path $root "tools\build-stage"
if (Test-Path -LiteralPath $stageRoot) { Remove-Item -LiteralPath $stageRoot -Recurse -Force }
if (Test-Path -LiteralPath $release) { Remove-Item -LiteralPath $release -Recurse -Force }
New-Item -ItemType Directory -Force -Path $release, $stageRoot | Out-Null

$targets = @(
	@{ Label = "amd64";   Arch = "amd64";   Extra = @{};                         Desc = "linux/amd64 (x86_64); OpenWrt x86/64, soft routers, VMs" },
	@{ Label = "386";     Arch = "386";     Extra = @{};                         Desc = "linux/386 (i386/i486/i586/i686); old 32-bit x86 OpenWrt" },
	@{ Label = "arm64";   Arch = "arm64";   Extra = @{};                         Desc = "linux/arm64 (aarch64); Cortex-A53/A72 and newer" },
	@{ Label = "armv7";   Arch = "arm";     Extra = @{ GOARM = "7" };            Desc = "linux/arm GOARM=7; 32-bit ARMv7 (arm_cortex-a7/a9/a15)" },
	@{ Label = "armv5";   Arch = "arm";     Extra = @{ GOARM = "5" };            Desc = "linux/arm GOARM=5; ARMv5/v6 32-bit (arm_arm1176, arm_arm926)" },
	@{ Label = "mipsel";  Arch = "mipsle";  Extra = @{ GOMIPS = "softfloat" };   Desc = "linux/mipsle softfloat; little-endian MIPS (mipsel_24kc, mipsel_74kc)" },
	@{ Label = "mips";    Arch = "mips";    Extra = @{ GOMIPS = "softfloat" };   Desc = "linux/mips softfloat; big-endian MIPS (mips_24kc, mips_74kc)" },
	@{ Label = "riscv64"; Arch = "riscv64"; Extra = @{};                         Desc = "linux/riscv64; 64-bit RISC-V" }
)

$tar = Join-Path $env:SystemRoot "System32\tar.exe"
if (-not (Test-Path -LiteralPath $tar)) { throw "tar.exe not found: $tar" }

$env:GOOS = "linux"
$sumLines = New-Object System.Collections.Generic.List[string]

foreach ($target in $targets) {
	$label = $target.Label
	Write-Host ""
	Write-Host "=== Building linux/$($target.Arch) -> $label ==="
	$env:GOARCH = $target.Arch
	foreach ($name in @("GOARM", "GOMIPS", "GOMIPS64")) {
		Remove-Item "Env:$name" -ErrorAction SilentlyContinue
	}
	foreach ($entry in $target.Extra.GetEnumerator()) {
		Set-Item -Path "Env:$($entry.Key)" -Value $entry.Value
	}

	$bundle = Join-Path $stageRoot "lanshare-$label"
	New-Item -ItemType Directory -Force -Path $bundle | Out-Null
	$binary = Join-Path $bundle "lanshare"
	& $Go build -trimpath -buildvcs=false -ldflags "-s -w" -o $binary .
	if ($LASTEXITCODE -ne 0) { throw "go build failed for $label" }

	Copy-Item -LiteralPath (Join-Path $root "files\install.sh") -Destination (Join-Path $bundle "install.sh")
	Copy-Item -LiteralPath (Join-Path $root "files\uninstall.sh") -Destination (Join-Path $bundle "uninstall.sh")
	Copy-Item -LiteralPath (Join-Path $root "files\etc\init.d\lanshare") -Destination (Join-Path $bundle "lanshare.init")
	Copy-Item -LiteralPath (Join-Path $root "files\lans") -Destination (Join-Path $bundle "lans")
	Copy-Item -LiteralPath (Join-Path $root "README.md") -Destination (Join-Path $bundle "README.md")
	$archText = @(
		"LanShare P2P 2.2.0"
		"Target: $($target.Desc)"
		"Go target: GOOS=linux GOARCH=$($target.Arch)"
		($target.Extra.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join " "
		"Built: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss K')"
	)
	[System.IO.File]::WriteAllText((Join-Path $bundle "ARCH"), (($archText | Where-Object { $_ -ne "" }) -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))

	$archive = Join-Path $release "lanshare-$label.tar.gz"
	& $tar -czf $archive -C $stageRoot "lanshare-$label"
	if ($LASTEXITCODE -ne 0) { throw "tar failed for $label" }
	$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
	$size = [math]::Round((Get-Item -LiteralPath $archive).Length / 1MB, 2)
	$binarySize = [math]::Round((Get-Item -LiteralPath $binary).Length / 1MB, 2)
	$sumLines.Add("$hash  lanshare-$label.tar.gz")
	Write-Host "Created lanshare-$label.tar.gz ($size MB archive, $binarySize MB binary)"
}

Remove-Item "Env:GOOS", "Env:GOARCH", "Env:GOARM", "Env:GOMIPS", "Env:GOMIPS64" -ErrorAction SilentlyContinue
Copy-Item -LiteralPath (Join-Path $root "README.md") -Destination (Join-Path $release "README.md")
$sumPath = Join-Path $release "SHA256SUMS"
[System.IO.File]::WriteAllText($sumPath, ($sumLines -join "`n") + "`n", (New-Object System.Text.UTF8Encoding($false)))

if (Test-Path -LiteralPath $stageRoot) { Remove-Item -LiteralPath $stageRoot -Recurse -Force }
Write-Host ""
Write-Host "Release directory: $release"
Write-Host "Checksums: $sumPath"
