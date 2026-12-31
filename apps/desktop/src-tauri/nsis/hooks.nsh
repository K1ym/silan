; Silan Windows NSIS Lifecycle Hooks (Tauri v2 bundle.windows.nsis.installerHooks)
; Keeps installation user-scoped (currentUser) and preserves user workspace data on upgrade/uninstall.

!macro NSIS_HOOK_PREINSTALL
  DetailPrint "Preparing Silan local runtime environment..."
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Silan desktop shell and embedded Node 24 runtime installed."
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Stopping Silan desktop shell before uninstall..."
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DetailPrint "Silan application binaries removed (local user workspace data preserved)."
!macroend
