import { MeshTxBuilder } from "@meshsdk/core";
import { CSLSerializer } from "@meshsdk/core-csl";
import { transactionProvider } from "@/lib/koios/provider";
import { guardCompletion } from "@/lib/completeTxWithFreshCostModels";

export async function getTxBuilder(
  network: number,
  useCslSerializer = false,
  refreshProtocolParameters = false,
) {
  const blockchainProvider = await transactionProvider(network);
  const txBuilder = new MeshTxBuilder({
    fetcher: blockchainProvider.fetcher,
    evaluator: blockchainProvider,
    ...(useCslSerializer ? { serializer: new CSLSerializer() } : {}),
    verbose: true,
    ...(refreshProtocolParameters
      ? { params: await blockchainProvider.fetcher.fetchProtocolParameters() }
      : {}),
  });
  if (network === 1) {
    txBuilder.setNetwork("mainnet");
  } else {
    txBuilder.setNetwork("preprod");
  }
  const costModels = await blockchainProvider.fetcher.fetchCostModels();
  txBuilder.setCostModels(costModels);
  return Object.assign(guardCompletion(txBuilder, blockchainProvider), {
    chainReader: blockchainProvider.fetcher,
  });
}
