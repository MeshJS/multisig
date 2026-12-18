import Head from "next/head";
import { useRouter } from "next/router";
import { LockKeyhole, UsersRound } from "lucide-react";

import { ContactList } from "@/components/pages/contacts/ContactList";
import { WalletPicker } from "@/components/pages/contacts/WalletPicker";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useUserStore } from "@/lib/zustand/user";
import { api } from "@/utils/api";

export default function ContactsPage() {
  const address = useUserStore((state) => state.userAddress);
  const requestReauth = useUserStore((state) => state.requestReauth);
  const router = useRouter();
  const session = api.auth.getWalletSession.useQuery(
    { address: address ?? "" },
    { enabled: !!address, retry: false, staleTime: 30_000 },
  );
  return (
    <main className="mx-auto w-full min-w-0 max-w-5xl space-y-5 p-4 md:p-8">
      <Head>
        <title>Contacts | Mesh Multisig</title>
      </Head>
      <h1 className="text-2xl font-semibold tracking-tight">Contacts</h1>
      {!router.isReady || session.isLoading ? (
        <p role="status">Loading contacts…</p>
      ) : !address || session.isError || !session.data?.authorized ? (
        <Card className="space-y-4 p-6">
          <p>Connect and authorise your wallet to manage contacts.</p>
          <Button onClick={requestReauth}>Authorise wallet</Button>
        </Card>
      ) : (
        <AddressBooks key={address} activeAddress={address} />
      )}
    </main>
  );
}

function AddressBooks({ activeAddress }: { activeAddress: string }) {
  const router = useRouter();
  const shared = router.query.tab === "wallet";
  const walletId = router.query.walletId;
  const books = api.contact.listWallets.useQuery(
    { activeAddress },
    { retry: false },
  );
  const wallets = books.isError ? [] : (books.data ?? []);
  const selected = wallets.find((wallet) => wallet.id === walletId);
  function navigate(walletTab: boolean, id?: string) {
    void router.push(
      {
        pathname: "/contacts",
        query: walletTab ? { tab: "wallet", ...(id && { walletId: id }) } : {},
      },
      undefined,
      { shallow: true, scroll: false },
    );
  }
  return (
    <Tabs
      value={shared ? "wallet" : "personal"}
      onValueChange={(value) => navigate(value === "wallet")}
    >
      <TabsList
        className="grid h-11 w-full grid-cols-2 sm:inline-flex sm:w-auto"
        aria-label="Address books"
      >
        <TabsTrigger value="personal" className="h-9 gap-2 px-1 sm:px-4">
          <LockKeyhole className="hidden h-4 w-4 sm:block" />
          My Contacts
        </TabsTrigger>
        <TabsTrigger value="wallet" className="h-9 gap-2 px-1 sm:px-4">
          <UsersRound className="hidden h-4 w-4 sm:block" />
          Wallet Contacts
        </TabsTrigger>
      </TabsList>
      <TabsContent value="personal" className="mt-4">
        <Card className="space-y-5 p-4 sm:p-6">
          <p className="text-sm text-muted-foreground">
            Only you can see these contacts and private notes. Use them across
            your wallets.
          </p>
          <ContactList activeAddress={activeAddress} wallets={wallets} />
        </Card>
      </TabsContent>
      <TabsContent value="wallet" className="mt-4">
        <Card className="space-y-5 p-4 sm:p-6">
          {books.isLoading ? (
            <p role="status">Loading wallets…</p>
          ) : books.isError ? (
            <div role="alert" className="space-y-3">
              <p>Could not load your wallets.</p>
              <Button variant="outline" onClick={() => void books.refetch()}>
                Retry
              </Button>
            </div>
          ) : (
            <>
              {wallets.length > 0 && (
                <div className="max-w-md">
                  <WalletPicker
                    wallets={wallets}
                    value={selected?.id ?? ""}
                    onSelect={(id) => navigate(true, id)}
                  />
                </div>
              )}
              {selected ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    Owners and signers of this wallet can see and edit these
                    contacts.
                  </p>
                  <ContactList
                    key={selected.id}
                    activeAddress={activeAddress}
                    wallet={selected}
                  />
                </>
              ) : walletId !== undefined ? (
                <p role="alert">
                  This wallet is unavailable or you no longer have access.{" "}
                  {wallets.length > 0 && "Choose another wallet."}
                </p>
              ) : wallets.length === 0 ? (
                <p>
                  No shared wallets yet. You can still save people in My
                  Contacts.
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Choose a wallet to view its shared contacts.
                </p>
              )}
            </>
          )}
        </Card>
      </TabsContent>
    </Tabs>
  );
}
