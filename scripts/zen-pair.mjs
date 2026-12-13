import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setImmediate as nextTick } from 'node:timers/promises'

// Only replace gateway I/O. Both peers run Zen's signed handshake and RPC framing.
export async function connectZenPair(t, root) {
  const require = createRequire(join(root, 'package.json'))
  const { generatePeerIdentity } = require('./lib/peer/crypto.js')
  const { PeerMux } = require('./lib/peer/mux.js')
  const { createAgentSessionsRpc } = require('./lib/agent-sessions-rpc.js')
  const peers = Array.from({ length: 2 }, () => ({ identity: generatePeerIdentity() }))
  for (const [index, peer] of peers.entries()) {
    const { identity } = peer
    const other = peers[1 - index]
    const rpc = createAgentSessionsRpc(() => ({
      agentSessionIdentity: () => ({ nodeId: identity.nodeId }),
      agentSessionPeers: () => mux.authenticatedPeers(),
      agentSessionFetch: id => mux.sessionPath(id) === 'none' ? undefined : mux.createFetchForPeer(id),
    }))
    const mux = new PeerMux({
      identity, networkId: '0123456789abcdef', relaySecret: () => '', relayHandler: () => undefined,
      agentSessionRequest: rpc.handlePeerRequest,
      sendGatewayBinary: bytes => setImmediate(() => other.mux.handleGatewayFrame(bytes)),
    })
    t.after(async () => { mux.close(); await rpc.dispose() })
    mux.ensureSession(other.identity.nodeId, other.identity.publicKeyHex, `peer-${1 - index}`)
    peer.mux = mux
    peer.agentSessions = rpc.service
  }
  for (const [index, peer] of peers.entries()) peer.mux.enableRelayPath(peers[1 - index].identity.nodeId)
  while (!peers.every(peer => peer.agentSessions.peers()[0]?.online)) await nextTick(undefined, { signal: t.signal })
  return peers.map(({ identity, agentSessions }) => ({ nodeId: identity.nodeId, agentSessions }))
}
