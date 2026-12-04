cask "tokenomics" do
  version "2.10.5"
  sha256 "dbe0a81309601831d7fd5f591d3a2900c83f08c597e061f4ca644ff0b871522a"

  url "https://trytokenomics.com/download/dmg/v#{version}",
      verified: "trytokenomics.com/download/"
  name "Tokenomics"
  desc "Menu bar app that tracks AI coding tool usage at a glance"
  homepage "https://github.com/rob-stout/Tokenomics"

  # Live-check against GitHub directly — the trytokenomics.com URL is a
  # counted redirect, not a list of releases.
  livecheck do
    url "https://github.com/rob-stout/Tokenomics/releases/latest"
    strategy :github_latest
  end

  auto_updates true

  app "Tokenomics.app"

  uninstall quit:       "com.robstout.tokenomics",
            login_item: "Tokenomics"

  zap trash: [
    "~/Library/Application Support/Tokenomics",
    "~/Library/Caches/com.robstout.tokenomics",
    "~/Library/Containers/com.robstout.tokenomics",
    "~/Library/Containers/com.robstout.tokenomics.widgets",
    "~/Library/Group Containers/group.com.robstout.tokenomics",
    "~/Library/HTTPStorages/com.robstout.tokenomics",
    "~/Library/Preferences/com.robstout.tokenomics.plist",
    "~/Library/Logs/Tokenomics",
    "~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Google/Chrome Beta/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Google/Chrome Canary/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Microsoft Edge/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Vivaldi/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Arc/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Chromium/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Google/Chrome Dev/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Microsoft Edge Beta/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Microsoft Edge Dev/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Microsoft Edge Canary/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/BraveSoftware/Brave-Browser-Beta/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/BraveSoftware/Brave-Browser-Nightly/NativeMessagingHosts/com.tokenomics.bridge.json",
    "~/Library/Application Support/Arc/User Data/NativeMessagingHosts/com.tokenomics.bridge.json",
  ]

  caveats <<~EOS
    Tokenomics updates automatically in-app via Sparkle.
    Use the built-in updater — `brew upgrade` is not supported for this cask.
  EOS
end
