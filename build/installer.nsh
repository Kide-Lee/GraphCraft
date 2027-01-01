; GraphCraft 自定义安装逻辑：安装时按用户选择把 graft 命令所在的
; resources\cli 目录注册进 PATH，卸载时仅移除该目录。
;
; electron-builder 在 MUI2.nsh 之前包含本文件，因此页面函数放在
; customPageAfterChangeDir 宏体内，在 assistedInstaller.nsh 的展开点才定义。
; 安装器与卸载器由 electron-builder 分两次编译（BUILD_UNINSTALLER），
; 对应的 PATH 辅助函数分别以普通名 / un. 前缀定义。

!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"

Var GraftMode
Var GraftPathTarget
Var GraftPathCurrent
Var GraftPathRemaining
Var GraftPathEntry
Var GraftPathCompare
Var GraftPathNew
Var GraftPathPos
Var GraftPathChar
Var GraftPathLen
Var GraftPathTooLong
Var GraftPathFirst
Var GraftPathMore

; 以下变量只在安装器（含自定义页 / customInit / customInstall）中使用，
; 卸载器单独编译时不能声明，否则会触发 NSIS 6001 警告（electron-builder 视为错误）。
!ifndef BUILD_UNINSTALLER
Var GraftAddToPathState
Var GraftAddToPathCheckbox
Var GraftPathFound
!endif

; 去掉 $GraftPathCompare 末尾的一个反斜杠（盘根 "C:\" 等短路径不处理）。
!macro GraftTrimTrailingBackslashMACRO FUNC
  Function ${FUNC}
    StrLen $GraftPathLen $GraftPathCompare
    ${If} $GraftPathLen > 3
      IntOp $GraftPathPos $GraftPathLen - 1
      StrCpy $GraftPathChar $GraftPathCompare 1 $GraftPathPos
      ${If} $GraftPathChar == "\"
        IntOp $GraftPathLen $GraftPathLen - 1
        StrCpy $GraftPathCompare $GraftPathCompare $GraftPathLen
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

; 读取 PATH 到 $GraftPathCurrent。
; $GraftMode = "all" 时读写所有用户的 HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment，
; 否则读写当前用户的 HKCU\Environment。
!macro GraftReadPathMACRO FUNC
  Function ${FUNC}
    ${If} $GraftMode == "all"
      ReadRegStr $GraftPathCurrent HKLM "SYSTEM\CurrentControlSet\Control\Session Manager\Environment" "Path"
    ${Else}
      ReadRegStr $GraftPathCurrent HKCU "Environment" "Path"
    ${EndIf}
    ; NSIS 变量最长 ${NSIS_MAX_STRLEN}-1 个字符；PATH 达到上限说明可能已被截断，
    ; 此时绝不写回（否则会丢掉用户的长 PATH 条目）。
    StrCpy $GraftPathTooLong "0"
    StrLen $GraftPathLen $GraftPathCurrent
    IntOp $GraftPathPos ${NSIS_MAX_STRLEN} - 1
    ${If} $GraftPathLen >= $GraftPathPos
      StrCpy $GraftPathTooLong "1"
    ${EndIf}
  FunctionEnd
!macroend

; 写回 REG_EXPAND_SZ 类型的 PATH，并通知系统环境已变化。
!macro GraftWritePathMACRO FUNC
  Function ${FUNC}
    ${If} $GraftMode == "all"
      WriteRegExpandStr HKLM "SYSTEM\CurrentControlSet\Control\Session Manager\Environment" "Path" "$GraftPathCurrent"
    ${Else}
      WriteRegExpandStr HKCU "Environment" "Path" "$GraftPathCurrent"
    ${EndIf}
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  FunctionEnd
!macroend

; 从 PATH 中仅移除与 $GraftPathTarget 相同的条目，其它条目与分号分隔保持原样。
!macro GraftRemovePathEntryMACRO FUNC READFUNC TRIMFUNC WRITEFUNC
  Function ${FUNC}
    StrCpy $GraftPathCompare $GraftPathTarget
    Call ${TRIMFUNC}
    StrCpy $GraftPathTarget $GraftPathCompare

    Call ${READFUNC}
    ${If} $GraftPathTooLong == "1"
      Return
    ${EndIf}
    ${If} $GraftPathCurrent == ""
      Return
    ${EndIf}

    StrCpy $GraftPathNew ""
    StrCpy $GraftPathFirst "1"
    StrCpy $GraftPathMore "1"
    StrCpy $GraftPathRemaining $GraftPathCurrent
    ${Do}
      ${If} $GraftPathMore != "1"
        ${ExitDo}
      ${EndIf}
      StrCpy $GraftPathMore "0"
      StrCpy $GraftPathEntry ""
      StrCpy $GraftPathPos 0
      ${Do}
        StrCpy $GraftPathChar $GraftPathRemaining 1 $GraftPathPos
        ${If} $GraftPathChar == ""
          StrCpy $GraftPathEntry $GraftPathRemaining
          StrCpy $GraftPathRemaining ""
          ${ExitDo}
        ${EndIf}
        ${If} $GraftPathChar == ";"
          StrCpy $GraftPathEntry $GraftPathRemaining $GraftPathPos
          IntOp $GraftPathPos $GraftPathPos + 1
          StrCpy $GraftPathRemaining $GraftPathRemaining "" $GraftPathPos
          StrCpy $GraftPathMore "1"
          ${ExitDo}
        ${EndIf}
        IntOp $GraftPathPos $GraftPathPos + 1
      ${Loop}

      StrCpy $GraftPathCompare $GraftPathEntry
      Call ${TRIMFUNC}
      ${If} $GraftPathCompare != ""
      ${AndIf} $GraftPathCompare == $GraftPathTarget
        ; 跳过目标条目
      ${Else}
        ${If} $GraftPathFirst == "1"
          StrCpy $GraftPathNew "$GraftPathEntry"
          StrCpy $GraftPathFirst "0"
        ${Else}
          StrCpy $GraftPathNew "$GraftPathNew;$GraftPathEntry"
        ${EndIf}
      ${EndIf}
    ${Loop}

    ${If} $GraftPathNew != $GraftPathCurrent
      StrCpy $GraftPathCurrent "$GraftPathNew"
      Call ${WRITEFUNC}
    ${EndIf}
  FunctionEnd
!macroend

!ifdef BUILD_UNINSTALLER
  !insertmacro GraftTrimTrailingBackslashMACRO un.GraftTrimTrailingBackslash
  !insertmacro GraftReadPathMACRO un.GraftReadPath
  !insertmacro GraftWritePathMACRO un.GraftWritePath
  !insertmacro GraftRemovePathEntryMACRO un.GraftRemovePathEntry un.GraftReadPath un.GraftTrimTrailingBackslash un.GraftWritePath
!else
  !insertmacro GraftTrimTrailingBackslashMACRO GraftTrimTrailingBackslash
  !insertmacro GraftReadPathMACRO GraftReadPath
  !insertmacro GraftWritePathMACRO GraftWritePath

  ; 判断 $GraftPathTarget 是否已作为完整条目出现在 $GraftPathCurrent 中（忽略大小写与末尾反斜杠）。
  ; 结果：$GraftPathFound = "1" 找到 / "0" 未找到。
  Function GraftPathContains
    StrCpy $GraftPathFound "0"
    StrCpy $GraftPathRemaining $GraftPathCurrent
    ${Do}
      StrCpy $GraftPathEntry ""
      StrCpy $GraftPathPos 0
      ${Do}
        StrCpy $GraftPathChar $GraftPathRemaining 1 $GraftPathPos
        ${If} $GraftPathChar == ""
          StrCpy $GraftPathEntry $GraftPathRemaining
          StrCpy $GraftPathRemaining ""
          ${ExitDo}
        ${EndIf}
        ${If} $GraftPathChar == ";"
          StrCpy $GraftPathEntry $GraftPathRemaining $GraftPathPos
          IntOp $GraftPathPos $GraftPathPos + 1
          StrCpy $GraftPathRemaining $GraftPathRemaining "" $GraftPathPos
          ${ExitDo}
        ${EndIf}
        IntOp $GraftPathPos $GraftPathPos + 1
      ${Loop}

      StrCpy $GraftPathCompare $GraftPathEntry
      Call GraftTrimTrailingBackslash
      ${If} $GraftPathCompare != ""
      ${AndIf} $GraftPathCompare == $GraftPathTarget
        StrCpy $GraftPathFound "1"
        ${ExitDo}
      ${EndIf}
      ${If} $GraftPathRemaining == ""
        ${ExitDo}
      ${EndIf}
    ${Loop}
  FunctionEnd

  ; 若 $GraftPathTarget 尚未在 PATH 中则追加（保留其它条目）。
  ; 结果：$GraftPathFound = "1" 已存在于 PATH / 已写入。
  Function GraftAddPathEntry
    StrCpy $GraftPathCompare $GraftPathTarget
    Call GraftTrimTrailingBackslash
    StrCpy $GraftPathTarget $GraftPathCompare

    Call GraftReadPath
    ${If} $GraftPathTooLong == "1"
      Return
    ${EndIf}
    Call GraftPathContains
    ${If} $GraftPathFound == "1"
      Return
    ${EndIf}

    ; 写回前按最终字符串长度判断（原 PATH + 可能的分隔符 + target）：
    ; ${NSIS_MAX_STRLEN}-1 是 NSIS 变量上限，达到即跳过写回，绝不截断。
    StrLen $GraftPathLen $GraftPathTarget
    StrLen $GraftPathPos $GraftPathCurrent
    ${If} $GraftPathPos != 0
      ; 原 PATH 以 ';' 结尾时直接接 target，否则还需再加一个分隔符。
      IntOp $GraftPathPos $GraftPathPos - 1
      StrCpy $GraftPathChar $GraftPathCurrent 1 $GraftPathPos
      ${If} $GraftPathChar != ";"
        IntOp $GraftPathLen $GraftPathLen + 1
      ${EndIf}
      StrLen $GraftPathPos $GraftPathCurrent
      IntOp $GraftPathLen $GraftPathLen + $GraftPathPos
    ${EndIf}
    IntOp $GraftPathPos ${NSIS_MAX_STRLEN} - 1
    ${If} $GraftPathLen >= $GraftPathPos
      StrCpy $GraftPathTooLong "1"
      Return
    ${EndIf}

    ${If} $GraftPathCurrent == ""
      StrCpy $GraftPathCurrent "$GraftPathTarget"
    ${Else}
      StrLen $GraftPathLen $GraftPathCurrent
      IntOp $GraftPathPos $GraftPathLen - 1
      StrCpy $GraftPathChar $GraftPathCurrent 1 $GraftPathPos
      ${If} $GraftPathChar == ";"
        StrCpy $GraftPathCurrent "$GraftPathCurrent$GraftPathTarget"
      ${Else}
        StrCpy $GraftPathCurrent "$GraftPathCurrent;$GraftPathTarget"
      ${EndIf}
    ${EndIf}
    Call GraftWritePath
    StrCpy $GraftPathFound "1"
  FunctionEnd

  !insertmacro GraftRemovePathEntryMACRO GraftRemovePathEntry GraftReadPath GraftTrimTrailingBackslash GraftWritePath
!endif

!macro customInit
  ; 默认勾选；升级/重装若此前明确取消（AddToPath = "0"）则保持取消。
  StrCpy $GraftAddToPathState "1"
  ReadRegStr $GraftPathCompare SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "AddToPath"
  ${If} $GraftPathCompare == "0"
    StrCpy $GraftAddToPathState "0"
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  Function GraftAddToPathPageCreate
    ; 更新 / 静默安装不显示页面，按 customInit 读到的状态（默认勾选）处理。
    ${If} ${isUpdated}
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "命令行工具" "graft 可在终端读写 GraphCraft 工程。"
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateCheckbox} 0 0 100% 12u "将 graft 命令添加到 PATH"
    Pop $GraftAddToPathCheckbox
    ${If} $GraftAddToPathState != "0"
      ${NSD_Check} $GraftAddToPathCheckbox
    ${EndIf}
    nsDialogs::Show
  FunctionEnd

  Function GraftAddToPathPageLeave
    ${NSD_GetState} $GraftAddToPathCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $GraftAddToPathState "1"
    ${Else}
      StrCpy $GraftAddToPathState "0"
    ${EndIf}
  FunctionEnd

  Page custom GraftAddToPathPageCreate GraftAddToPathPageLeave
!macroend

!macro customInstall
  StrCpy $GraftMode $installMode
  StrCpy $GraftPathTarget "$INSTDIR\resources\cli"
  ${If} $GraftAddToPathState == "0"
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "AddToPath" "0"
    Call GraftRemovePathEntry
  ${Else}
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "AddToPath" "1"
    Call GraftAddPathEntry
  ${EndIf}
!macroend

!macro customUnInstall
  ; 仅当此前注册过（AddToPath 非 "0"）才清理；只移除 $INSTDIR\resources\cli 这一项。
  ; 升级时旧卸载器先运行（--updated）：跳过移除，由新安装器按自己的选择处理，
  ; 避免更新失败时把仍然有效的 PATH 条目删掉。
  ${IfNot} ${isUpdated}
    StrCpy $GraftMode $installMode
    ReadRegStr $GraftPathCompare SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" "AddToPath"
    ${If} $GraftPathCompare != "0"
      StrCpy $GraftPathTarget "$INSTDIR\resources\cli"
      Call un.GraftRemovePathEntry
    ${EndIf}
  ${EndIf}
!macroend
