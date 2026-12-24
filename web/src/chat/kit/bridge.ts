// MeetIQ's Android app offers phone notifications and a loudspeaker switch through a page bridge. OneTask has no such app:
// these answers make the screens use the browser's own notifications and sound output.
export type Bridge = { postMessage: (data: string) => void }
export const bridge = (): Bridge | null => null
export const inAndroidApp = () => false
export const appNotify = (_title: string, _body: string, _link: string, _tag: string) => false
export const appNotifyPermission = () => Promise.resolve(false)
export const appSpeaker = (_on?: boolean): Promise<boolean | null> => Promise.resolve(null)
/** The bell reloads (components/Layout.tsx). */
export const notifyNotificationsChanged = () => window.dispatchEvent(new Event('tf:notifs'))
