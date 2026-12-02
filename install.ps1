<#
.SYNOPSIS
  Install herdr-markdown-editor mods (editor, files-editor, file-link-opener) into Herdr Desktop on Windows.
  Safely merges into your personal layout without overwriting other installed mods.
#>
param(
  [string]$AppHome = (Join-Path $env:USERPROFILE ".config\herdr-app"),
  [string]$LayoutName = "workspace",
  [switch]$SkipKeys
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ModsDst = Join-Path $AppHome "mods"
$LayoutsDir = Join-Path $AppHome "layouts"
$LayoutFile = Join-Path $LayoutsDir "$LayoutName.json"
$HerdrExe = Join-Path $env:LOCALAPPDATA "Programs\herdr-app\herdr-app.exe"

if (-not (Test-Path $AppHome)) {
  throw "Herdr config directory not found: $AppHome. Launch Herdr Desktop once first."
}

function Copy-ModSafely([string]$Name) {
  $src = Join-Path $RepoRoot "mods\$Name"
  $dst = Join-Path $ModsDst $Name
  New-Item -ItemType Directory -Force -Path $dst | Out-Null
  # Copy mod.json FIRST ("place": "none") so Herdr's file watcher never auto-docks the mod.
  Copy-Item (Join-Path $src "mod.json") (Join-Path $dst "mod.json") -Force
  Get-ChildItem $src -Recurse | Where-Object { $_.FullName -ne (Join-Path $src "mod.json") } | ForEach-Object {
    $rel = $_.FullName.Substring($src.Length + 1)
    $target = Join-Path $dst $rel
    if ($_.PSIsContainer) {
      New-Item -ItemType Directory -Force -Path $target | Out-Null
    } else {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
      Copy-Item $_.FullName $target -Force
    }
  }
  Write-Host "  [ok] Installed mod: $Name" -ForegroundColor Green
}

Write-Host "Installing herdr-markdown-editor into $AppHome ..." -ForegroundColor Cyan
Copy-ModSafely "editor"
Copy-ModSafely "files-editor"
Copy-ModSafely "file-link-opener"

# Ensure personal layout exists (never modify shipped main.json)
if (-not (Test-Path $LayoutFile)) {
  $mainLayout = Join-Path $LayoutsDir "main.json"
  if (-not (Test-Path $mainLayout)) { throw "Shipped layout not found: $mainLayout" }
  $rawMain = [System.IO.File]::ReadAllText($mainLayout, [System.Text.Encoding]::UTF8)
  $objMain = $rawMain | ConvertFrom-Json
  if ($objMain.PSObject.Properties['title']) { $objMain.title = "Workspace" } else { $objMain | Add-Member -NotePropertyName 'title' -NotePropertyValue "Workspace" }
  [System.IO.File]::WriteAllText($LayoutFile, ($objMain | ConvertTo-Json -Depth 40) + "`n", (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "  [ok] Created personal layout: $LayoutFile" -ForegroundColor Green
}

# Patch personal layout incrementally (replace files -> files-editor, add file-link-opener)
$rawLayout = [System.IO.File]::ReadAllText($LayoutFile, [System.Text.Encoding]::UTF8)
$layoutObj = $rawLayout | ConvertFrom-Json

function Patch-Tree($node) {
  if ($null -eq $node) { return }
  if ($node.PSObject.Properties['content'] -and $null -ne $node.content -and $node.content.PSObject.Properties['mod']) {
    if ($node.content.mod -eq "files") {
      $node.content.mod = "files-editor"
    }
  }
  if ($node.PSObject.Properties['children'] -and $null -ne $node.children) {
    foreach ($ch in $node.children) { Patch-Tree $ch }
  }
}
Patch-Tree $layoutObj

if (-not $layoutObj.PSObject.Properties['link_handlers']) {
  $layoutObj | Add-Member -NotePropertyName 'link_handlers' -NotePropertyValue @()
}
$handlers = @($layoutObj.link_handlers | Where-Object { $_ -ne "file-link-opener" })
$handlers += "file-link-opener"
$layoutObj.link_handlers = $handlers

[System.IO.File]::WriteAllText($LayoutFile, ($layoutObj | ConvertTo-Json -Depth 40) + "`n", (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  [ok] Updated layout: $LayoutFile" -ForegroundColor Green

# Merge editor shortcuts into keys.json
if (-not $SkipKeys) {
  $keysFile = Join-Path $AppHome "keys.json"
  $keysObj = if (Test-Path $keysFile) {
    ([System.IO.File]::ReadAllText($keysFile, [System.Text.Encoding]::UTF8)) | ConvertFrom-Json
  } else {
    [PSCustomObject]@{}
  }
  if (-not $keysObj.PSObject.Properties['mod:editor']) {
    $keysObj | Add-Member -NotePropertyName 'mod:editor' -NotePropertyValue ([PSCustomObject]@{})
  }
  $editorKeys = @{
    "ctrl-s"       = "editor.save"
    "cmd-s"        = "editor.save"
    "alt-z"        = "editor.wrap"
    "ctrl-g"       = "editor.goto"
    "ctrl-shift-v" = "editor.preview"
    "cmd-shift-v"  = "editor.preview"
  }
  foreach ($k in $editorKeys.Keys) {
    if (-not $keysObj.'mod:editor'.PSObject.Properties[$k]) {
      $keysObj.'mod:editor' | Add-Member -NotePropertyName $k -NotePropertyValue $editorKeys[$k]
    }
  }
  [System.IO.File]::WriteAllText($keysFile, ($keysObj | ConvertTo-Json -Depth 20) + "`n", (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "  [ok] Updated shortcuts in keys.json" -ForegroundColor Green
}

if (Test-Path $HerdrExe) {
  & $HerdrExe do layout.switch --name $LayoutName | Out-Null
  Write-Host "  [ok] Switched Herdr to layout '$LayoutName'" -ForegroundColor Green
}

Write-Host "`nDone! Click any file in Files panel or Ctrl+Click a path in your terminal." -ForegroundColor Cyan
