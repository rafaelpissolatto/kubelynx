import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CopyLink } from './CopyLink'

const LINK = 'http://kubelynx.test/?namespace=shop'

function setup(clipboard: unknown, execCommand?: () => boolean) {
  const user = userEvent.setup()
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
  render(<CopyLink getLink={() => LINK} />)
  return user
}

const button = () => screen.getByRole('button')
const status = () => screen.getByRole('status')
const manual = () => screen.queryByRole('textbox')

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(document, 'execCommand')
})

describe('CopyLink', () => {
  it('copies and confirms, visibly and to a screen reader', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const user = setup({ writeText })
    expect(status()).toBeEmptyDOMElement()

    await user.click(button())
    expect(writeText).toHaveBeenCalledWith(LINK)
    await waitFor(() => expect(button()).toHaveTextContent('Copied'))
    expect(status()).toHaveTextContent('Link copied')
    await waitFor(() => expect(button()).toHaveTextContent('Copy link'), { timeout: 4000 })
    expect(status()).toBeEmptyDOMElement()
  })

  it.each([
    ['missing (plain http)', undefined],
    ['refusing', { writeText: () => Promise.reject(new Error('denied')) }],
  ])('falls back to execCommand when the clipboard API is %s', async (_what, clipboard) => {
    let copied = ''
    const user = setup(clipboard, () => {
      copied = (document.activeElement as HTMLTextAreaElement).value
      return true
    })
    await user.click(button())
    await waitFor(() => expect(status()).toHaveTextContent('Link copied'))
    expect(copied).toBe(LINK)
    expect(button()).toHaveFocus()
    expect(manual()).toBeNull()
  })

  it("leaves the reader's text selection as it was after the fallback", async () => {
    const user = setup(undefined, () => {
      document.getSelection()?.removeAllRanges()
      return true
    })
    const text = document.body.appendChild(document.createElement('p'))
    text.textContent = 'sum(rate(…))'
    button().focus()
    document.getSelection()?.selectAllChildren(text)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(status()).toHaveTextContent('Link copied'))
    expect(document.getSelection()?.toString()).toBe('sum(rate(…))')
    text.remove()
  })

  it('offers the link to copy by hand when nothing else works', async () => {
    const user = setup(undefined, () => false)
    await user.click(button())
    await waitFor(() => expect(manual()).toHaveFocus())
    expect(manual()).toHaveValue(LINK)
    expect(manual()).toHaveAccessibleName(/Copy the link from here/)
    expect(status()).toBeEmptyDOMElement()
    expect(button()).toHaveTextContent('Copy link')

    await user.keyboard('{Escape}')
    expect(manual()).toBeNull()
    expect(button()).toHaveFocus()
  })
})
