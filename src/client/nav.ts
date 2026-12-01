/**
 * Opening and closing the panel.
 *
 * The layout service is only reachable through injected services, while the
 * footer entry and the panel are plain components, so the service is parked here
 * once `apply` has it.
 */
export interface Navigator {
  select(panel: string | null): void
}

export const nav: Navigator = { select: () => undefined }
