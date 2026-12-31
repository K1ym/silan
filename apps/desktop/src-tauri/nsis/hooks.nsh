; Silan Windows NSIS Lifecycle Hooks (Tauri v2 bundle.windows.nsis.installerHooks)
; Keeps installation user-scoped (currentUser), cleanly releases tray-resident Silan.exe and
; embedded Node 24 runtime file locks before NTFS extraction/removal, and preserves user workspace data.

!macro _SILAN_RELEASE_INSTALL_LOCKS PHASE
  Push $0
  IfFileExists "$INSTDIR\Silan.exe" 0 _silan_skip_graceful_${PHASE}
    DetailPrint "Requesting graceful shutdown of tray-resident Silan desktop shell..."
    nsExec::ExecToLog '"$INSTDIR\Silan.exe" --quit'
    Pop $0
    Sleep 800
  _silan_skip_graceful_${PHASE}:
  nsExec::ExecToLog 'taskkill /F /IM "Silan.exe" /T'
  Pop $0
  IfFileExists "$INSTDIR\resources\runtime\node\node.exe" 0 _silan_skip_node_${PHASE}
    DetailPrint "Releasing embedded Silan Node 24 runtime process handles..."
    nsExec::ExecToLog `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith(\"$INSTDIR\", [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"`
    Pop $0
    Sleep 400
  _silan_skip_node_${PHASE}:
  Pop $0
  ClearErrors
!macroend

!macro NSIS_HOOK_PREINSTALL
  DetailPrint "Preparing Silan local runtime environment..."
  !insertmacro _SILAN_RELEASE_INSTALL_LOCKS "preinstall"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Silan desktop shell and embedded Node 24 runtime installed."
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Stopping Silan desktop shell before uninstall..."
  !insertmacro _SILAN_RELEASE_INSTALL_LOCKS "preuninstall"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DetailPrint "Silan application binaries removed (local user workspace data preserved)."
!macroend
