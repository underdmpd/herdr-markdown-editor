<#
.SYNOPSIS
  Uninstall herdr-markdown-editor mods and restore native Files panel in your personal layout.
#>
param(
  [string]$AppHome = (Join-Path $env:USERPROFILE ".config\herdr-app"),
  [string]$LayoutName = "workspace"
)

$ErrorActionPreference = "Stop"
$LayoutFile = Join-Path $AppHome "layouts\$LayoutName.json"

if (Test-Path $LayoutFile) {
  $raw = [System.IO.File]::ReadAllText($LayoutFile, [System.Text.Encoding]::UTF8)
  $obj = $raw | ConvertFrom-Json
  function Restore-Tree($node) {
    if ($null -eq $node) { return }
    if ($node.PSObject.Properties['content'] -and $null -ne $node.content -and $node.content.PSObject.Properties['mod']) {
      if ($node.content.mod -eq "files-editor") { $node.content.mod = "files" }
    }
    if ($node.PSObject.Properties['children'] -and $null -ne $node.children) {
      foreach ($ch in $node.children) { Restore-Tree $ch }
    }
  }
  Restore-Tree $obj
  if ($obj.PSObject.Properties['link_handlers']) {
    $obj.link_handlers = @($obj.link_handlers | Where-Object { $_ -ne "file-link-opener" })
  }
  [System.IO.File]::WriteAllText($LayoutFile, ($obj | ConvertTo-Json -Depth 40) + "`n", (New-Object System.Text.UTF8Encoding($false)))
  Write-Host "  [ok] Reverted layout references in $LayoutFile" -ForegroundColor Green
}

foreach ($m in @("editor", "files-editor", "file-link-opener")) {
  $dir = Join-Path $AppHome "mods\$m"
  if (Test-Path $dir) {
    Remove-Item $dir -Recurse -Force
    Write-Host "  [ok] Removed mod: $m" -ForegroundColor Green
  }
}
Write-Host "`nUninstalled herdr-markdown-editor." -ForegroundColor Cyan
