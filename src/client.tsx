/**
 * Browser half: styles, locale namespace, the panel and the footer entry.
 *
 * The bundle is a single file; the loader calls `apply` once the plugin is
 * mounted, and `inject` names the services we need from the client runtime.
 */
import * as React from 'react'
import { NS, PANEL } from './contracts.js'
import { Entry } from './client/entry.js'
import { nav } from './client/nav.js'
import { Page } from './client/page.js'
import styles from './client/styles.css'

export const inject = ['slots', 'locale', 'layout']

interface SlotOptions {
  name: string
  [key: string]: unknown
}

interface LayoutService {
  selectPanel(panel: string | null): void
}

interface ClientContext {
  effect(run: () => (() => void) | void, label?: string): void
  inject(deps: string[], callback: (scoped: { layout: LayoutService }) => void): void
  locale: {
    register(namespace: string, dictionaries: Record<string, Record<string, string>>): unknown
  }
  slots: {
    inject(slot: string, run: () => unknown): unknown
    register(options: SlotOptions, component: React.ComponentType<Record<string, never>>): unknown
  }
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => {
    const element = document.createElement('style')
    element.dataset.plugin = NS
    element.textContent = styles
    document.head.append(element)
    return () => {
      element.remove()
    }
  }, 'performance-linux: styles')

  ctx.effect(() => {
    ctx.locale.register(NS, {
      zh: { title: 'DSH 性能监控', entry: '性能' },
      en: { title: 'DSH Performance Monitor', entry: 'Performance' },
    })
  }, 'performance-linux: locale')

  ctx.inject(['layout'], (scoped) => {
    nav.select = (panel) => scoped.layout.selectPanel(panel)
  })

  ctx.effect(() => {
    ctx.slots.inject('main', () =>
      ctx.slots.register({ name: 'main', key: PANEL, locale: NS }, Page),
    )
    ctx.slots.inject('sidebar.footer.action', () =>
      ctx.slots.register({ name: 'sidebar.footer.action', id: PANEL, order: 60, label: () => '性能' }, Entry),
    )
  }, 'performance-linux: mounts')
}
