import { devices, test } from "@playwright/test";
import { sendTests } from "./sends";

const { defaultBrowserType, ...iphone } = devices["iPhone 14"];
const screen = { width: 390, height: 844 };
test.use({ ...iphone, viewport: screen, screen, browserName: "webkit" });

sendTests(true);
