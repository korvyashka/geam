// Without the network, on a phone: an iPhone's Safari (WebKit).
import { devices, test } from "@playwright/test";
import { offlineTests } from "./offline";

const { defaultBrowserType, ...iphone } = devices["iPhone 14"];
const base = Number(new URL(process.env.BASE_URL!).port);
test.use({ ...iphone, viewport: { width: 390, height: 844 }, browserName: "webkit" });
offlineTests({ phone: true, origin: `http://127.0.0.1:${base + 5}`, code: "/code5" });
