; =========================================================================
; Eloquence — Windows installer (NSIS 3.11, cross-built on Linux)
;
; Per-user installation into %LOCALAPPDATA%\Programs\Eloquence:
;   - no admin rights, no UAC prompt
;   - Start-menu + desktop shortcuts, "Add/Remove programs" entry
;   - upgrade-safe: running instances are stopped before files are copied
;   - uninstaller asks whether to keep local data (analyses, db, models)
;
; Defines provided by scripts/installer/build-installer.sh:
;   OUTFILE    absolute path of the produced setup executable
;   PAYLOAD    absolute path of the staging tree (the Eloquence/ root)
;   ICONICO    absolute path of the application icon (.ico)
;   ESTSIZEKB  estimated installed size in KB (decimal)
; =========================================================================

Unicode true
ManifestDPIAware true

!define APPNAME   "Eloquence"
!define VERSION   "1.0.0"
!define VERSION4  "1.0.0.0"
!define UNINSTKEY "Eloquence"

!include "MUI2.nsh"

Name    "${APPNAME} ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Eloquence"
InstallDirRegKey HKCU "Software\${UNINSTKEY}" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 16
BrandingText "${APPNAME} — local, offline speech analysis"

!define MUI_ICON   "${ICONICO}"
!define MUI_UNICON "${ICONICO}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Welcome to the ${APPNAME} ${VERSION} Setup"
!define MUI_WELCOMEPAGE_TEXT "This wizard installs ${APPNAME} — local, offline phonetic analysis of English speech — for the current user. No admin rights are required.$\r$\n$\r$\nAfter installation, the first launch downloads the speech models once (~1.9 GB; internet is needed once). Everything after that runs entirely on this computer: audio never leaves it.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Eloquence.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch ${APPNAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${VERSION4}"
VIAddVersionKey "ProductName"     "${APPNAME}"
VIAddVersionKey "ProductVersion"  "${VERSION}"
VIAddVersionKey "FileVersion"     "${VERSION4}"
VIAddVersionKey "CompanyName"     "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} ${VERSION} Setup"
VIAddVersionKey "LegalCopyright"  "MIT License"

; ------------------------------------------------------------------ macros

!macro KillApp
  DetailPrint "Closing ${APPNAME} if it is running..."
  nsExec::Exec "taskkill /F /T /IM ${APPNAME}.exe"
  nsExec::Exec "powershell -NoProfile -ExecutionPolicy Bypass -Command $\"Get-Process node,python,ffmpeg,ffprobe -ErrorAction SilentlyContinue | Where-Object Path -like '$INSTDIR*' | Stop-Process -Force$\""
  Sleep 800
!macroend

!macro Shortcuts
  CreateDirectory "$SMPROGRAMS\${APPNAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk" "$INSTDIR\Eloquence.exe" "" "$INSTDIR\resources\icon.ico"
  CreateShortCut "$SMPROGRAMS\${APPNAME}\Uninstall ${APPNAME}.lnk" "$INSTDIR\Uninstall ${APPNAME}.exe" "" "$INSTDIR\resources\icon.ico"
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\Eloquence.exe" "" "$INSTDIR\resources\icon.ico"
!macroend

!macro WriteUninstallReg
  WriteRegStr HKCU "Software\${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "DisplayName" "${APPNAME} ${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "Publisher" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "DisplayIcon" "$INSTDIR\resources\icon.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall ${APPNAME}.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall ${APPNAME}.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "NoRepair" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}" "EstimatedSize" ${ESTSIZEKB}
!macroend

; ------------------------------------------------------------------ install

Section "${APPNAME}" SEC_MAIN
  SectionIn RO
  !insertmacro KillApp
  SetOutPath "$INSTDIR"
  DetailPrint "Copying application files (~2 GB)..."
  File "/oname=Eloquence.exe" "${PAYLOAD}\Eloquence.exe"
  File "/oname=Readme.txt" "${PAYLOAD}\Readme.txt"
  File "/oname=THIRD-PARTY-NOTICES.txt" "${PAYLOAD}\THIRD-PARTY-NOTICES.txt"
  File /r "${PAYLOAD}\resources"
  WriteUninstaller "$INSTDIR\Uninstall ${APPNAME}.exe"
  !insertmacro Shortcuts
  !insertmacro WriteUninstallReg
SectionEnd

; --------------------------------------------------------------- uninstall

Section "Uninstall"
  !insertmacro KillApp
  MessageBox MB_YESNO|MB_ICONQUESTION "Keep your local data?$\r$\n$\r$\nYes: your analyses, database and the downloaded speech models (~1.9 GB) are preserved, so a later reinstall picks up where you left off.$\r$\nNo: everything is removed, including your analyses." IDYES un_keep IDNO un_wipe

un_wipe:
  RMDir /r "$INSTDIR"
  RMDir /r "$APPDATA\${APPNAME}"
  Goto un_reg

un_keep:
  ; delete the app tree but preserve resources\app\{db, data, .cache,
  ; eloquence.env, eloquence.log, server.log}
  FindFirst $R0 $R1 "$INSTDIR\*"
inst_loop:
    StrCmp $R1 "" inst_done
    StrCmp $R1 "." inst_next
    StrCmp $R1 ".." inst_next
    StrCmp $R1 "resources" inst_res
    Goto inst_del

inst_del:
    IfFileExists "$INSTDIR\$R1\*.*" inst_isdir
    Delete "$INSTDIR\$R1"
    IfFileExists "$INSTDIR\$R1" inst_isdir
    Goto inst_next
inst_isdir:
    RMDir /r "$INSTDIR\$R1"
    Goto inst_next
inst_next:
    FindNext $R0 $R1
    Goto inst_loop
inst_done:
    FindClose $R0
    RMDir "$INSTDIR"
    Goto un_reg

inst_res:
  FindFirst $R2 $R3 "$INSTDIR\resources\*"
res_loop:
    StrCmp $R3 "" res_done
    StrCmp $R3 "." res_next
    StrCmp $R3 ".." res_next
    StrCmp $R3 "app" res_app
    Goto res_del

res_del:
    IfFileExists "$INSTDIR\resources\$R3\*.*" res_isdir
    Delete "$INSTDIR\resources\$R3"
    IfFileExists "$INSTDIR\resources\$R3" res_isdir
    Goto res_next
res_isdir:
    RMDir /r "$INSTDIR\resources\$R3"
    Goto res_next
res_next:
    FindNext $R2 $R3
    Goto res_loop
res_done:
    FindClose $R2
    FindClose $R0
    RMDir "$INSTDIR\resources"
    RMDir "$INSTDIR"
    Goto un_reg

res_app:
  FindFirst $R4 $R5 "$INSTDIR\resources\app\*"
app_loop:
    StrCmp $R5 "" app_done
    StrCmp $R5 "." app_next
    StrCmp $R5 ".." app_next
    StrCmp $R5 "db" app_next
    StrCmp $R5 "data" app_next
    StrCmp $R5 ".cache" app_next
    StrCmp $R5 "eloquence.env" app_next
    StrCmp $R5 "eloquence.log" app_next
    StrCmp $R5 "server.log" app_next
    Goto app_del

app_del:
    IfFileExists "$INSTDIR\resources\app\$R5\*.*" app_isdir
    Delete "$INSTDIR\resources\app\$R5"
    IfFileExists "$INSTDIR\resources\app\$R5" app_isdir
    Goto app_next
app_isdir:
    RMDir /r "$INSTDIR\resources\app\$R5"
    Goto app_next
app_next:
    FindNext $R4 $R5
    Goto app_loop
app_done:
    FindClose $R4
    FindClose $R2
    FindClose $R0
    RMDir "$INSTDIR\resources\app"
    RMDir "$INSTDIR\resources"
    RMDir "$INSTDIR"
    Goto un_reg

un_reg:
  Delete "$DESKTOP\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}\Uninstall ${APPNAME}.lnk"
  RMDir "$SMPROGRAMS\${APPNAME}"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTKEY}"
  DeleteRegKey HKCU "Software\${UNINSTKEY}"
SectionEnd
