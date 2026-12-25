import { expect, test } from "@playwright/test";
import { resetWamMaps } from "../utils/map-editor/uploader";
import Map from "../utils/map";
import { oidcLogout, oidcMatrixUserLogin } from "../utils/oidc";
import { getPage} from "../utils/auth";
import {isMobile} from "../utils/isMobile";
import Menu from "../utils/menu";
import ChatUtils from "./chatUtils";

test.setTimeout(120000);

test.describe("Matrix chat tests @oidc @matrix @nowebkit", () => {
  test.beforeEach(
    "Ignore tests on webkit because of issue with camera and microphone",

    async ({ request, browserName }) => {
      // WebKit has issue with camera
      test.skip(browserName === 'webkit', 'WebKit has issues with camera/microphone');
      await resetWamMaps(request);
      await ChatUtils.resetMatrixDatabase();
    }
  );

  test.afterAll("reset matrix database", async () => {
    await ChatUtils.resetMatrixDatabase();
  });

  test("Open matrix Chat", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));

    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await expect(page.getByTestId("chat")).toBeAttached();

    await page.context().close();
  });
  test("Create a public chat room", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await expect(page.getByText(publicChatRoomName)).toBeAttached();

    await page.context().close();
  });
  test("Send messages in public chat room", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();
    const chatMessageContent = "This is a test message";
    await page.getByTestId("messageInput").fill(chatMessageContent);
    await page.getByTestId("sendMessageButton").click();
    await expect(page.getByText(chatMessageContent)).toBeAttached();

    await page.context().close();
  });
  test("Send application messages in public chat room", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();
    const chatMessageContent = "This is a test message";
    await page.getByTestId("messageInput").click();
    await page.getByTestId("messageInput").fill(chatMessageContent);
    await page.getByTestId("sendMessageButton").click();
    await expect(page.getByText(chatMessageContent)).toBeAttached();

    await page.context().close();
  });
  test("A YouTube link shows a preview that plays in place", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();

    // There is no app list any more: links are pasted like any text.
    await expect(page.getByTestId("addApplicationButton")).not.toBeAttached();

    const chatMessageContent = "watch this https://www.youtube.com/watch?v=6ZfuNTqbHE8";
    await page.getByTestId("messageInput").click();
    await page.getByTestId("messageInput").fill(chatMessageContent);
    // While typing, the preview shows above the message box.
    await expect(page.getByTestId("composerLinkPreview")).toBeVisible();
    await page.getByTestId("sendMessageButton").click();
    await expect(page.getByTestId("composerLinkPreview")).not.toBeAttached();

    // The message previews under its text; the card stands for the link that ended it.
    await expect(page.getByText("watch this")).toBeVisible();
    await expect(page.getByTestId("youtubeLinkPreview")).toBeVisible();
    await expect(page.getByText("https://www.youtube.com/watch?v=6ZfuNTqbHE8")).not.toBeAttached();

    await page.getByTestId("youtubeLinkPreviewPlay").click();
    await expect(page.getByTestId("youtubeLinkPreviewPlayer")).toBeAttached();

    // × above the message box sends the link without a preview: it stays a link in the text.
    await page.getByTestId("messageInput").fill("no card https://www.youtube.com/watch?v=kkJ7wWidnp8");
    await page.getByTestId("composerLinkPreviewClose").click();
    await expect(page.getByTestId("composerLinkPreview")).not.toBeAttached();
    await page.getByTestId("sendMessageButton").click();
    await expect(page.getByRole("link", { name: "https://www.youtube.com/watch?v=kkJ7wWidnp8" })).toBeVisible();
    await expect(page.getByTestId("youtubeLinkPreview")).toHaveCount(1);

    await page.context().close();
  });
  test("Reply to message", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();
    const chatMessageContent = "This is a test message";
    await page.getByTestId("messageInput").fill(chatMessageContent);
    await page.getByTestId("sendMessageButton").click();
    await ChatUtils.messageAction(page, chatMessageContent, "reply");
    await page.getByTestId("messageInput").fill("Sample response");
    await page.getByTestId("sendMessageButton").click();
    await expect(page.getByText(chatMessageContent)).toHaveCount(2);

    await page.context().close();
  });

  test("React to message and remove reaction to message", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();
    const chatMessageContent = "This is a test message";
    await page.getByTestId("messageInput").fill(chatMessageContent);
    await page.getByTestId("sendMessageButton").click();
    await ChatUtils.messageAction(page, chatMessageContent, "react");
    await page.getByRole('menuitem', { name: 'grinning face', exact: true }).click();
    await expect(page.locator('.reactions-bar').getByText('😀')).toBeVisible();
    await page.locator('.reactions-bar').getByText('😀').click();
    await expect(
        page.locator('.reactions-bar').getByText('😀')
    ).toBeHidden();

    await page.context().close();
  });

  test("Remove message", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();
    const chatMessageContent = "This is a test message";
    await page.getByTestId("messageInput").fill(chatMessageContent);
    await page.getByTestId("sendMessageButton").click();
    await ChatUtils.messageAction(page, chatMessageContent, "delete");
    await expect(page.getByText(chatMessageContent)).not.toBeAttached();

    await page.context().close();
  });

  test("Edit message", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();
    const chatMessageContent = "This is a test message";
    const chatMessageEdited = "This is a test edited message";
    await page.getByTestId("messageInput").fill(chatMessageContent);
    await page.getByTestId("sendMessageButton").click();
    await ChatUtils.messageAction(page, chatMessageContent, "edit");
    await page.getByTestId("editMessageInput").fill(chatMessageEdited);
    await page.getByTestId("saveMessageEditionButton").click();
    await expect(page.getByText(chatMessageEdited)).toBeAttached();
    await expect(page.getByText(chatMessageContent)).not.toBeAttached();
    await page.close();
    await page.context().close();
  });

  test("Cancel edit message", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const publicChatRoomName = ChatUtils.getRandomName();
    await page.getByTestId("createRoomName").fill(publicChatRoomName);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createRoomButton").click();
    await page.getByText(publicChatRoomName).click();
    const chatMessageContent = "This is a test message";
    const chatMessageEdited = "This is a test edited message";
    await page.getByTestId("messageInput").fill(chatMessageContent);
    await page.getByTestId("sendMessageButton").click();
    await ChatUtils.messageAction(page, chatMessageContent, "edit");
    await page.getByTestId("editMessageInput").fill(chatMessageEdited);
    await page.getByTestId("cancelMessageEditionButton").click();
    await expect(page.getByText(chatMessageEdited)).not.toBeAttached();
    await expect(page.getByText(chatMessageContent)).toBeAttached();
    await page.close();
    await page.context().close();
  });

  // test("Create a private chat room", async ({ browser }) => {
  //   const page = await getPage(browser, 'Alice', Map.url("empty"));
  //   await oidcMatrixUserLogin(page);
  //   await ChatUtils.openChat(page);
  //   await ChatUtils.openCreateRoomDialog(page);
  //   const privateChatRoom = ChatUtils.getRandomName();
  //   await page.getByTestId("createRoomName").fill(privateChatRoom);
  //   await page.getByTestId("createRoomVisibility").selectOption("private");
  //   await page.getByTestId("createRoomButton").click();
  //   await expect(page.getByText(privateChatRoom)).toBeAttached();
  //   await page.close();
  //   await page.context().close();
  // });

  // test("Create a private encrypted chat room (new user)", async ({
  //   browser }) => {
  //   const page = await getPage(browser, 'Alice', Map.url("empty"));
  //   await oidcMatrixUserLogin(page);
  //   await ChatUtils.openChat(page);
  //   await ChatUtils.openCreateRoomDialog(page);
  //   const privateChatRoom = `Encrypted_${ChatUtils.getRandomName()}`;
  //   await page.getByTestId("createRoomName").fill(privateChatRoom);
  //   await page.getByTestId("createRoomVisibility").selectOption("private");
  //   await page.getByText('Activate end to end encryption').click();
  //   await page.getByTestId("createRoomEncryption").check();
  //   await page.getByTestId("createRoomButton").click();
  //   await ChatUtils.initEndToEndEncryption(privateChatRoom, page, page.context());
  //   await expect(page.getByText(privateChatRoom)).toBeAttached();
  //   await page.close();
  //   await page.context().close();
  // });

  // test("Send message in private chat room (new user)", async ({
  //   browser }) => {
  //   const page = await getPage(browser, 'Alice', Map.url("empty"));
  //   await oidcMatrixUserLogin(page);
  //   await ChatUtils.openChat(page);
  //   await ChatUtils.openCreateRoomDialog(page);
  //   const privateChatRoom = `Encrypted_${ChatUtils.getRandomName()}`;
  //   await page.getByTestId("createRoomName").fill(privateChatRoom);
  //   await page.getByTestId("createRoomVisibility").selectOption("private");
  //   await page.getByText('Activate end to end encryption').click();
  //   await page.getByTestId("createRoomEncryption").check();
  //   await page.getByTestId("createRoomButton").click();
  //   await ChatUtils.initEndToEndEncryption(privateChatRoom, page, page.context());
  //   await page.getByText(privateChatRoom).click();
  //   const chatMessageContent = "This is a test message";
  //   await page.getByTestId("messageInput").fill(chatMessageContent);
  //   await page.getByTestId("sendMessageButton").click();
  //   await expect(page.getByText(chatMessageContent)).toBeAttached();
  //   await page.close();
  //   await page.context().close();
  // });

  test("Retrieve encrypted message", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const privateChatRoom = `Encrypted_${ChatUtils.getRandomName()}`;
    await page.getByTestId("createRoomName").fill(privateChatRoom);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    // await page.getByTestId("createRoomVisibility").selectOption("private");
    await page.getByText('Activate end to end encryption').click();
    await page.getByTestId("createRoomEncryption").check();
    await page.getByTestId("createRoomButton").click();
    await ChatUtils.initEndToEndEncryption(privateChatRoom, page, page.context());
    await ChatUtils.showRoom(page, privateChatRoom);
    const chatMessageContent = "This is a test message";
    await page.getByTestId("messageInput").fill(chatMessageContent);

    //We need to wait for the room key to be uploaded
    const roomKeyBackupPromise = page.waitForResponse(
      (response) =>
        response.url().includes("keys?version") && response.status() === 200
    );
    await page.getByTestId("sendMessageButton").click();
    await roomKeyBackupPromise;

    //We need to wait for anonym login to prevent issue with logout/login fast processing
    const anonymLoginPromise = page.waitForResponse(
      (response) =>
        response.url().includes("anonymLogin") && response.status() === 200
    );
    //eslint-disable-next-line playwright/no-conditional-in-test
    if (isMobile(page)) {
      await ChatUtils.closeChat(page);
    }
    await oidcLogout(page);
    await anonymLoginPromise;
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await page.getByText(privateChatRoom).click();
    await ChatUtils.restoreEncryption(page);
    await expect(page.getByText(chatMessageContent)).toBeAttached();
    await page.close();
    await page.context().close();
  });

  test("Retrieve encrypted message after cancelling passphrase request", async ({
    browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const privateChatRoom = `Encrypted_${ChatUtils.getRandomName()}`;
    await page.getByTestId("createRoomName").fill(privateChatRoom);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    // await page.getByTestId("createRoomVisibility").selectOption("private");
    await page.getByText('Activate end to end encryption').click();
    await page.getByTestId("createRoomEncryption").check();
    await page.getByTestId("createRoomButton").click();
    await ChatUtils.initEndToEndEncryption(privateChatRoom, page, page.context());
    await ChatUtils.showRoom(page, privateChatRoom);
    const chatMessageContent = "This is a test message";
    await page.getByTestId("messageInput").fill(chatMessageContent);

    //We need to wait for the room key to be uploaded
    const roomKeyBackupPromise = page.waitForResponse(
      (response) =>
        response.url().includes("keys?version") && response.status() === 200
    );
    await page.getByTestId("sendMessageButton").click();
    await roomKeyBackupPromise;

    //We need to wait for anonym login to prevent issue with logout/login fast processing
    const anonymLoginPromise = page.waitForResponse(
      (response) =>
        response.url().includes("anonymLogin") && response.status() === 200
    );
    //eslint-disable-next-line playwright/no-conditional-in-test
    if (isMobile(page)) {
      await ChatUtils.closeChat(page);
    }
    await oidcLogout(page);
    await anonymLoginPromise;

    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await page.getByText(privateChatRoom).click();
    //await page.getByTestId("VerifyWithPassphraseButton").click();
    await page.getByText("Cancel").click();
    await expect(page.getByText("Failed to decrypt")).toBeAttached();
    await page.getByTestId("chatBackward").click();
    await ChatUtils.restoreEncryptionFromButton(page);
    await page.getByText(privateChatRoom).click();
    await expect(page.getByText(chatMessageContent)).toBeAttached();
    await page.close();
    await page.context().close();
  });

  test("Key creation should stop after the SSO process is canceled", async ({
    browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const privateChatRoom = `Encrypted_${ChatUtils.getRandomName()}`;
    await page.getByTestId("createRoomName").fill(privateChatRoom);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    // await page.getByTestId("createRoomVisibility").selectOption("private");
    await page.getByText('Activate end to end encryption').click();
    await page.getByTestId("createRoomEncryption").check();
    await page.getByTestId("createRoomButton").click();
    await page.getByText(privateChatRoom).click();
    await ChatUtils.cancelledContinueWithSSO(page, page.context());
    await page.getByTestId("chatBackward").click();

    await expect(
      page.getByText("Chat recovery key creation")
    ).not.toBeAttached();
    await expect(page.getByText("Encryption not configured")).toBeAttached();
    await page.close();
    await page.context().close();
  });

  test("Create a public folder", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateFolderDialog(page);
    const publicFolder = ChatUtils.getRandomName();
    await page.getByTestId("createFolderName").fill(publicFolder);
    // await page.getByTestId("createFolderVisibility").selectOption("public");
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createFolderButton").click();
    await expect(page.getByText(publicFolder)).toBeAttached();
    await page.close();
    await page.context().close();
  });

  test("Create a private folder", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateFolderDialog(page);
    const privateFolder = ChatUtils.getRandomName();
    await page.getByTestId("createFolderName").fill(privateFolder);
    // await page.getByTestId("createFolderVisibility").selectOption("private");
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createFolderButton").click();
    await expect(page.getByText(privateFolder)).toBeAttached();
    await page.close();
    await page.context().close();
  });

  test("Create a nested folder", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);

    await ChatUtils.openCreateFolderDialog(page);
    const privateFolder1 = ChatUtils.getRandomName();
    await page.getByTestId("createFolderName").fill(privateFolder1);
    // await page.getByTestId("createFolderVisibility").selectOption("private");
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createFolderButton").click();
    await expect(page.getByText(privateFolder1)).toBeAttached();

    const privateFolder2 = ChatUtils.getRandomName();
    //eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(1000);
    await ChatUtils.openCreateFolderDialog(page, privateFolder1);
    await page.getByTestId("createFolderName").fill(privateFolder2);
    // await page.getByTestId("createFolderVisibility").selectOption("private");
    await page.getByTestId("createFolderButton").click();


    await expect(page.getByText(privateFolder2)).toBeHidden({
      timeout: 60000,
    });
    await page.getByText(privateFolder1).click();
    await expect(page.getByText(privateFolder2)).toBeVisible();
    await page.close();
    await page.context().close();
  });

  test("Create a room in a folder", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);

    await ChatUtils.openCreateFolderDialog(page);
    const privateFolder1 = ChatUtils.getRandomName();
    await page.getByTestId("createFolderName").fill(privateFolder1);
    // await page.getByTestId("createFolderVisibility").selectOption("private");
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createFolderButton").click();
    await expect(page.getByText(privateFolder1)).toBeAttached();

    const room = ChatUtils.getRandomName();
    await ChatUtils.openCreateRoomDialog(page, privateFolder1);
    await page.getByTestId("createRoomName").fill(room);
    // await page.getByTestId("createRoomVisibility").selectOption("public");
    await page.getByTestId("createRoomButton").click();
    //eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(1000);
    await page.getByText(privateFolder1).click();
    await expect(page.getByText(room)).toBeAttached();

    await page.close();
    await page.context().close();
  });

  test("Create a restricted room", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);

    await ChatUtils.openCreateFolderDialog(page);
    const privateFolder1 = ChatUtils.getRandomName();
    await page.getByTestId("createFolderName").fill(privateFolder1);
    // await page.getByTestId("createFolderVisibility").selectOption("private");
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    await page.getByTestId("createFolderButton").click();
    await expect(page.getByText(privateFolder1)).toBeAttached();
    const room = ChatUtils.getRandomName();
    await ChatUtils.openCreateRoomDialog(page, privateFolder1);
    await page.getByTestId("createRoomName").fill(room);
    // await page.getByTestId("createRoomVisibility").selectOption("restricted");
    await page.getByTestId("createRoomButton").click();
    await page.getByTestId(`toggleFolder${privateFolder1}`).click();

    await expect(page.getByText(room)).toBeAttached();
    await page.close();
    await page.context().close();
  });

  test("Rooms and folders share one list, newest first, with no sections to open", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);

    const olderRoom = ChatUtils.getRandomName();
    await ChatUtils.openCreateRoomDialog(page);
    await page.getByTestId("createRoomName").fill(olderRoom);
    await page.getByTestId("createRoomButton").click();
    await expect(page.getByText(olderRoom)).toBeAttached();

    const newerRoom = ChatUtils.getRandomName();
    await ChatUtils.openCreateRoomDialog(page);
    await page.getByTestId("createRoomName").fill(newerRoom);
    await page.getByTestId("createRoomButton").click();
    await expect(page.getByText(newerRoom)).toBeAttached();

    const folder = ChatUtils.getRandomName();
    await ChatUtils.openCreateFolderDialog(page);
    await page.getByTestId("createFolderName").fill(folder);
    await page.getByTestId("createFolderButton").click();

    const list = page.getByTestId("oneChatList");
    const items = list.getByTestId("oneChatListItem");
    // No accordion: the rooms and the folder are all in the one list straight away.
    await expect(page.getByTestId("roomAccordeon")).toHaveCount(0);
    await expect(list.getByTestId(olderRoom)).toBeVisible();
    await expect(list.getByTestId(newerRoom)).toBeVisible();
    await expect(list.getByText(folder)).toBeVisible();
    await expect(items.filter({ has: page.getByTestId(newerRoom) })).toHaveCount(1);

    // A new message moves its room to the top.
    await list.getByTestId(olderRoom).click();
    await page.getByTestId("messageInput").fill("Bump to the top");
    await page.getByTestId("sendMessageButton").click();
    await expect(page.getByText("Bump to the top")).toBeAttached();
    await page.getByTestId("chatBackward").click();
    await expect(items.first().getByTestId(olderRoom)).toBeVisible();

    await page.context().close();
  });

  test("Footer: search is a button that opens the field, and one + offers New message, New room and New folder", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);

    // Search is a button in the footer: the field appears when it is tapped, focused, and Cancel puts the footer back.
    await expect(page.getByTestId("chatSearchInput")).toHaveCount(0);
    await page.getByTestId("chatSearchOpen").click();
    await expect(page.getByTestId("chatSearchInput")).toBeFocused();
    await expect(page.getByTestId("openOptionToCreateRoomOrFolder")).toHaveCount(0);
    await page.getByTestId("chatSearchCancel").click();
    await expect(page.getByTestId("chatSearchInput")).toHaveCount(0);
    await expect(page.getByTestId("chatSearchOpen")).toBeVisible();

    const plus = page.getByTestId("openOptionToCreateRoomOrFolder");
    await plus.click();
    await expect(page.getByTestId("openNewMessageButton")).toBeVisible();
    await expect(page.getByTestId("openCreateRoomModalButton")).toBeVisible();
    await expect(page.getByTestId("openCreateFolderModalButton")).toBeVisible();

    // Escape closes the menu and gives focus back to the +.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("openNewMessageButton")).toBeHidden();
    await expect(plus).toBeFocused();

    // New message: People tab, search focused, ready to pick someone.
    await plus.click();
    await page.getByTestId("openNewMessageButton").click();
    await expect(page.getByTestId("chatSearchInput")).toBeFocused();
    await expect(page.getByTestId("openOptionToCreateRoomOrFolder")).toHaveCount(0);

    await page.context().close();
  });

  test("Footer: guests keep search on People and get no +", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await ChatUtils.openChat(page);
    await expect(page.getByTestId("openOptionToCreateRoomOrFolder")).toHaveCount(0);

    await page.locator(".userList").click();
    await page.getByTestId("chatSearchOpen").click();
    await expect(page.getByTestId("chatSearchInput")).toBeVisible();
    await expect(page.getByTestId("openOptionToCreateRoomOrFolder")).toHaveCount(0);

    await page.context().close();
  });

  test("Verify a session with emoji", async ({ browser }) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await Menu.openMenuIfMobile(page);
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const privateChatRoom = `Encrypted_${ChatUtils.getRandomName()}`;
    await page.getByTestId("createRoomName").fill(privateChatRoom);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    // await page.getByTestId("createRoomVisibility").selectOption("private");
    await page.getByText('Activate end to end encryption').click();
    await page.getByTestId("createRoomEncryption").check();
    await page.getByTestId("createRoomButton").click();
    await ChatUtils.initEndToEndEncryption(privateChatRoom, page, page.context());

    await using otherPage = await getPage(browser, 'Bob', Map.url("empty"));
    await Menu.openMenuIfMobile(otherPage);
    await oidcMatrixUserLogin(otherPage);
    await ChatUtils.openChat(otherPage);
    await otherPage.getByTestId('chatBackward').click();
    await otherPage.getByText(privateChatRoom).click();
    await otherPage.getByTestId("VerifyWithAnotherDeviceButton").click();

    await page.getByTestId("VerifyTheSessionButton").click();

    await page.getByTestId("matchButton").click();

    await otherPage.getByTestId("matchButton").click();

    await expect(page.getByTestId("understoodButton")).toBeAttached();

    await expect(otherPage.getByTestId("understoodButton")).toBeAttached();
    await otherPage.context().close();
    await page.context().close();
  });

  test("Verify a session with emoji , one device click on mismatch button", async ({browser,
  } ) => {
    await using page = await getPage(browser, 'Alice', Map.url("empty"));
    await Menu.openMenuIfMobile(page);
    await oidcMatrixUserLogin(page);
    await ChatUtils.openChat(page);
    await ChatUtils.openCreateRoomDialog(page);
    const privateChatRoom = `Encrypted_${ChatUtils.getRandomName()}`;
    await page.getByTestId("createRoomName").fill(privateChatRoom);
    await page.getByPlaceholder('Users').click();
    await page.getByPlaceholder('Users').press('Enter');
    // await page.getByTestId("createRoomVisibility").selectOption("private");
    await page.getByText('Activate end to end encryption').click();
    await page.getByTestId("createRoomEncryption").check();
    await page.getByTestId("createRoomButton").click();
    await ChatUtils.initEndToEndEncryption(privateChatRoom, page, page.context());
    const otherPage = await getPage(browser, 'Bob', Map.url("empty"));
    await Menu.openMenuIfMobile(otherPage);
    await oidcMatrixUserLogin(otherPage);
    await ChatUtils.openChat(otherPage);
    await otherPage.getByTestId('chatBackward').click();
    await otherPage.getByText(privateChatRoom).click();
    await otherPage.getByTestId("VerifyWithAnotherDeviceButton").click();

    await page.getByTestId("VerifyTheSessionButton").click();

    await page.getByTestId("matchButton").click();

    await otherPage.getByTestId("mismatchButton").click();

    await expect(page.getByTestId("errorEmojiLabel")).toBeAttached();

    await otherPage.close();
    await otherPage.context().close();
    await page.close();
    await page.context().close();
  });
});
