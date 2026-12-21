# sync-shared.ps1 — копирует общий код (shared/) в обе платформенные папки.
# Запускать ПОСЛЕ любых правок в shared/ перед сборкой.
# Использование:  powershell -ExecutionPolicy Bypass -File .\sync-shared.ps1
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

function Copy-Tree($from, $to) {
    if (-not (Test-Path $from)) { throw "нет источника: $from" }
    if (Test-Path $to) { Remove-Item $to -Recurse -Force }
    Copy-Item $from $to -Recurse -Force
    # проверка, что копия непустая
    $n = (Get-ChildItem $to -Recurse -File).Count
    if ($n -eq 0) { throw "копия пуста: $to" }
    return $n
}

$src = Join-Path $root 'shared'
$win = Join-Path $root 'Note_clean_(win)\shared'
$and = Join-Path $root 'Note_clean_(android)\app\src\main\assets\shared'

$w = Copy-Tree $src $win
$a = Copy-Tree $src $and

# sanity: Android не должен получить win.js-тег? — наоборот: win.js безопасно
# отключается при отсутствии ncFile, тег остаётся (единый index.html).
$tagWin = Select-String -Path $and\ui\index.html -Pattern 'win\.js' -Quiet

Write-Output "shared -> win:    $w файлов"
Write-Output "shared -> android: $a файлов"
Write-Output "android index содержит win.js (единый UI): $tagWin"
Write-Output "OK"
