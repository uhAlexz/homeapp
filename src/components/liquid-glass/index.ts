// Liquid Glass — vendored subset of https://github.com/bilalgursen/liquid-glass (MIT, see ./LICENSE and ./NOTICE.md).
// Only the dependency-free components are included (no @ui-sdk/*, no three):
//
//   GlassActionButton  merge   — its arrow is a droplet that melts in when pressed, and stays
//   GlassBadge         flow    — text flows through the glass
//   GlassSlideToConfirm drag  — drag the glass thumb to the end to confirm
//   GlassCard          hold    — a card of glass: holds your content, its rim bends what slides behind
//
// Building block: GlassLayer turns any positioned element into liquid glass.
export { GlassActionButton, type GlassActionButtonProps, type GlassActionState } from './glass-action-button'
export { GlassBadge, type GlassBadgeProps } from './glass-badge'
export { GlassSlideToConfirm, type GlassSlideToConfirmProps, type GlassSlideState, type GlassSlideSize } from './glass-slide-to-confirm'
export { GlassCard, type GlassCardProps } from './glass-card'
export { GlassLayer, GlassStyles, GLASS_CSS, type GlassLayerProps, type GlassMaterial, type GlassDroplet, type GlassOptics } from './glass-layer'
