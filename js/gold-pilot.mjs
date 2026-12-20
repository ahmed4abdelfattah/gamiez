import {goldRoom} from './gold-room.mjs'
import {verifiedLobby} from './verified-lobby.mjs'

// Release switch. Drain open rooms before changing builds. No runtime fallback.
export const verifiedGold=true

export function pilot(handlers){
 return verifiedLobby(handlers,goldRoom,pub=>pub.pro)
}
