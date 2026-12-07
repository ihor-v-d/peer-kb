;(() => {
  const reference = document.querySelector('.skill-reference')
  const picker = reference.querySelector('.skill-picker')
  const messages = reference.querySelectorAll('[data-skill-message]')
  const buttons = reference.querySelectorAll('[data-copy-example]')
  const feedbackFor = (button) => button.closest('.skill-prompt').querySelector('.skill-feedback')

  function showClient() {
    const prefix = picker.querySelector(':checked').value === 'claude' ? '/' : '$'
    for (const message of messages) message.textContent = prefix + message.textContent.slice(1)
    for (const button of buttons) {
      button.textContent = 'Copy'
      feedbackFor(button).textContent = ''
    }
  }

  picker.hidden = false
  showClient()
  picker.addEventListener('change', showClient)
  for (const button of buttons) {
    button.hidden = false
    button.addEventListener('click', async () => {
      const message = document.getElementById(button.dataset.copyExample)
      const text = message.textContent
      const feedback = feedbackFor(button)
      try {
        await navigator.clipboard.writeText(text)
        if (message.textContent !== text) return
        button.textContent = 'Copied'
        feedback.textContent = 'Copied. Paste into your agent’s chat.'
      } catch {
        if (message.textContent !== text) return
        const range = document.createRange()
        range.selectNodeContents(message)
        message.focus()
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        button.textContent = 'Copy'
        feedback.textContent = 'Message selected. Use your device’s Copy command.'
      }
    })
  }
})()
