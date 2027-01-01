#!/bin/bash

if type update-alternatives >/dev/null 2>&1; then
    # Remove previous link if it doesn't use update-alternatives
    if [ -L '/usr/bin/${executable}' -a -e '/usr/bin/${executable}' -a "`readlink '/usr/bin/${executable}'`" != '/etc/alternatives/${executable}' ]; then
        rm -f '/usr/bin/${executable}'
    fi
    update-alternatives --install '/usr/bin/${executable}' '${executable}' '/opt/${sanitizedProductName}/${executable}' 100 || ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
else
    ln -sf '/opt/${sanitizedProductName}/${executable}' '/usr/bin/${executable}'
fi

# Check if user namespaces are supported by the kernel and working with a quick test:
if ! { [[ -L /proc/self/ns/user ]] && unshare --user true; }; then
    # Use SUID chrome-sandbox only on systems without user namespaces:
    chmod 4755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
else
    chmod 0755 '/opt/${sanitizedProductName}/chrome-sandbox' || true
fi

if hash update-mime-database 2>/dev/null; then
    update-mime-database /usr/share/mime || true
fi

if hash update-desktop-database 2>/dev/null; then
    update-desktop-database /usr/share/applications || true
fi

# Install apparmor profile. (Ubuntu 24+)
# First check if the version of AppArmor running on the device supports our profile.
# This is in order to keep backwards compatibility with Ubuntu 22.04 which does not support abi/4.0.
# In that case, we just skip installing the profile since the app runs fine without it on 22.04.
#
# Those apparmor_parser flags are akin to performing a dry run of loading a profile.
# https://wiki.debian.org/AppArmor/HowToUse#Dumping_profiles
#
# Unfortunately, at the moment AppArmor doesn't have a good story for backwards compatibility.
# https://askubuntu.com/questions/1517272/writing-a-backwards-compatible-apparmor-profile
if apparmor_status --enabled > /dev/null 2>&1; then
  APPARMOR_PROFILE_SOURCE='/opt/${sanitizedProductName}/resources/apparmor-profile'
  APPARMOR_PROFILE_TARGET='/etc/apparmor.d/${executable}'
  if apparmor_parser --skip-kernel-load --debug "$APPARMOR_PROFILE_SOURCE" > /dev/null 2>&1; then
    cp -f "$APPARMOR_PROFILE_SOURCE" "$APPARMOR_PROFILE_TARGET"

    # Updating the current AppArmor profile is not possible and probably not meaningful in a chroot'ed environment.
    # Use cases are for example environments where images for clients are maintained.
    # There, AppArmor might correctly be installed, but live updating makes no sense.
    if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
      # Extra flags taken from dh_apparmor:
      # > By using '-W -T' we ensure that any abstraction updates are also pulled in.
      # https://wiki.debian.org/AppArmor/Contribute/FirstTimeProfileImport
      apparmor_parser --replace --write-cache --skip-read-cache "$APPARMOR_PROFILE_TARGET"
    fi
  else
    echo "Skipping the installation of the AppArmor profile as this version of AppArmor does not seem to support the bundled profile"
  fi
fi

# GraphCraft: register the graft CLI on PATH, as chosen in the debconf question (default: yes).
# The launcher runs the bundled self-contained CLI through GraphCraft's Electron runtime,
# so no system Node.js is required. Only a link that we own is ever created or removed.
GRAFT_CLI='/opt/${sanitizedProductName}/resources/cli/graft'
GRAFT_LINK='/usr/bin/graft'
GRAFT_ADD_PATH=true
if [ -r /usr/share/debconf/confmodule ]; then
    . /usr/share/debconf/confmodule
    RET=true
    db_input high graphcraft/add-to-path || true
    db_go || true
    db_get graphcraft/add-to-path || true
    if [ "$RET" = "false" ] || [ "$RET" = "0" ]; then
        GRAFT_ADD_PATH=false
    fi
    db_stop || true
fi
if [ "$GRAFT_ADD_PATH" = "true" ] && [ -f "$GRAFT_CLI" ]; then
    chmod 0755 "$GRAFT_CLI" || true
    if [ -L "$GRAFT_LINK" ] && [ "$(readlink "$GRAFT_LINK")" = "$GRAFT_CLI" ]; then
        # Refresh our own link; a failing ln must never fail the postinst.
        ln -sfn "$GRAFT_CLI" "$GRAFT_LINK" || echo "GraphCraft: warning: could not refresh $GRAFT_LINK; add $GRAFT_CLI to PATH manually." >&2
    elif [ -e "$GRAFT_LINK" ] || [ -L "$GRAFT_LINK" ]; then
        # Anything else (another package's file/link, a user file, or a directory) is left untouched.
        echo "GraphCraft: warning: $GRAFT_LINK already exists and is not managed by GraphCraft; leaving it unchanged. Add $GRAFT_CLI to PATH manually or remove that path." >&2
    else
        ln -sfn "$GRAFT_CLI" "$GRAFT_LINK" || echo "GraphCraft: warning: could not create $GRAFT_LINK; add $GRAFT_CLI to PATH manually." >&2
    fi
elif [ -L "$GRAFT_LINK" ] && [ "$(readlink "$GRAFT_LINK")" = "$GRAFT_CLI" ]; then
    # The question was declined (or the launcher is gone): drop only our own link.
    rm -f "$GRAFT_LINK" || true
fi
