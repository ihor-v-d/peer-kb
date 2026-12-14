;(() => {
  const build = JSON.parse(document.getElementById('setup-build').textContent)
  const field = document.getElementById('setup-prompt')
  const button = document.getElementById('copy-prompt')
  const status = document.getElementById('copy-status')
  const source = document.getElementById('install-source')
  const address = new URL(location.href)
  const loopback =
    address.hostname === 'localhost' ||
    address.hostname.endsWith('.localhost') ||
    address.hostname === '[::1]' ||
    /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(address.hostname)
  const localFile = address.protocol === 'file:'
  const served = ['http:', 'https:'].includes(address.protocol)
  if (!build.localPreview && served) {
    field.value = build.quickMessage.replace('start.md', () => new URL('start.md', address).href)
  } else if (build.localPreview && (localFile || (loopback && served))) {
    const archive = new URL('../' + encodeURIComponent(build.archive), address)
    let install
    if (localFile) {
      let filename = decodeURIComponent(archive.pathname)
      const windows = /^\/[a-z]:\//i.test(filename) || !!archive.hostname
      if (windows)
        filename = (archive.hostname ? '//' + archive.hostname + filename : filename.slice(1)).replaceAll(
          '/',
          '\\',
        )
      const quoted = "'" + filename.replaceAll("'", windows ? "''" : "'\\''") + "'"
      install = `Use this local archive on the same computer${windows ? ' in PowerShell' : ''}.\nnpm install --global ${quoted}\nIf the archive is unavailable, build it first. ${build.checkoutInstall}`
      source.textContent = `Local file preview · Archive on this computer · v${build.version}`
    } else {
      // A URL is a package spec. Quoting keeps path punctuation out of the shell.
      const url = archive.href.replaceAll("'", '%27')
      install = `Install the archive from this local preview server.\nnpm install --global '${url}'\nIf the archive is unavailable, build it first. ${build.checkoutInstall}`
      source.textContent = `Local server preview · Keep this server running during setup · v${build.version}`
    }
    field.value = field.defaultValue.replace(build.hostedInstall, () => install)
  }
  button.hidden = false
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(field.value)
      button.querySelector('span').textContent = 'Copied'
      status.dataset.confirmed = ''
      status.textContent = 'Copied.'
    } catch {
      delete status.dataset.confirmed
      button.querySelector('span').textContent = 'Copy setup prompt'
      field.focus()
      field.select()
      field.setSelectionRange(0, field.value.length)
      status.textContent = 'Prompt selected. Use your device’s Copy command, then paste it into your agent.'
    }
  })
})()
