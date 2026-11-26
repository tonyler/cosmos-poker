import { StargateClient } from '@cosmjs/stargate'

export const COSMOS_HUB_CHAIN_ID = 'cosmoshub-4'
export const COSMOS_ADDRESS_PREFIX = 'cosmos'
export const ATOM_DENOM = 'uatom'

export async function connectCosmosHub(rpcUrl: string): Promise<StargateClient> {
  const client = await StargateClient.connect(rpcUrl)
  try {
    const chainId = await client.getChainId()
    if (chainId !== COSMOS_HUB_CHAIN_ID) {
      throw new Error(`Expected Cosmos Hub mainnet (${COSMOS_HUB_CHAIN_ID}), RPC reported ${chainId}`)
    }
    return client
  } catch (error) {
    client.disconnect()
    throw error
  }
}
