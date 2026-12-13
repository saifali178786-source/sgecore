
/* SDE CORE - CUSTOMER SUPPORT WITH FILE ATTACHMENTS
   Automatic support access for every authenticated customer.
   Includes automatic ticket discovery and reliable message polling.
*/
(function () {
  "use strict";

  const client =
    typeof sgecoreSupabase !== "undefined"
      ? sgecoreSupabase
      : null;

  if (!client) {
    console.error("SDE Support: Supabase client was not found.");
    return;
  }

  const BUCKET = "support-attachments";
  const MAX_FILE_SIZE = 10 * 1024 * 1024;

  const ALLOWED_TYPES = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf"
  ];

  const $ = id => document.getElementById(id);

  const widget = $("sge-support-widget");
  const toggle = $("sge-support-toggle");
  const panel = $("sge-support-panel");
  const closeButton = $("sge-chat-close");
  const messagesBox = $("sge-chat-messages");
  const input = $("sge-chat-input");
  const sendButton = $("sge-chat-send");
  const statusBox = $("sge-chat-status");
  const closedNotice = $("sge-chat-closed");
  const heading = $("sge-chat-heading");

  if (
    !widget ||
    !toggle ||
    !panel ||
    !messagesBox ||
    !input ||
    !sendButton
  ) {
    console.error("SDE Support: Chat elements are missing.");
    return;
  }

  const composer = input.closest(".sge-chat-composer");

  if (!composer) {
    console.error("SDE Support: Chat composer was not found.");
    return;
  }

  let currentUser = null;
  let activeTicket = null;
  let sending = false;
  let pollHandle = null;
  let supportEnabled = false;

  let ticketRefreshInProgress = false;
  let messageLoadInProgress = false;
  let pendingMessageReload = false;
  let sessionVersion = 0;

  let renderedTicketId = null;
  const renderedMessageIds = new Set();

  // --------------------------------------------------
  // ATTACHMENT CONTROLS
  // --------------------------------------------------

  const attachLabel = document.createElement("label");

  attachLabel.textContent = "＋";
  attachLabel.title = "Attach an image, screenshot, or PDF";
  attachLabel.setAttribute("aria-label", "Attach a file");

  attachLabel.style.cssText =
    "display:grid;place-items:center;flex:0 0 44px;width:44px;height:44px;" +
    "border:1px solid #806b3c;border-radius:10px;background:#17283b;" +
    "color:#e5c878;font-size:25px;font-weight:700;cursor:pointer;";

  const fileInput = document.createElement("input");

  fileInput.type = "file";
  fileInput.accept =
    ".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf";

  fileInput.style.display = "none";

  attachLabel.appendChild(fileInput);

  const filePreview = document.createElement("div");

  filePreview.style.cssText =
    "display:none;padding:7px 12px;color:#e5c878;background:#0b1727;" +
    "font-size:12px;overflow-wrap:anywhere;";

  composer.insertBefore(attachLabel, input);
  composer.parentNode.insertBefore(filePreview, composer);

  // --------------------------------------------------
  // STATUS AND DISPLAY
  // --------------------------------------------------

  function status(message, isError) {
    if (!statusBox) return;

    statusBox.textContent = message || "";
    statusBox.classList.toggle("error", Boolean(isError));
  }

  function showWelcome(message) {
    messagesBox.replaceChildren();

    const welcome = document.createElement("div");

    welcome.className = "sge-chat-welcome";
    welcome.textContent = message;

    messagesBox.appendChild(welcome);
  }

  function setClosed(closed) {
    const disabled =
      Boolean(closed) ||
      !currentUser ||
      sending ||
      !supportEnabled;

    if (closedNotice) {
      closedNotice.classList.toggle("visible", Boolean(closed));
    }

    input.disabled = disabled;
    sendButton.disabled = disabled;

    attachLabel.style.opacity = disabled ? ".45" : "1";
    attachLabel.style.pointerEvents = disabled ? "none" : "auto";

    input.placeholder = closed
      ? "This conversation is closed"
      : !currentUser
        ? "Please sign in to continue"
        : "Type your message...";
  }

  // --------------------------------------------------
  // MESSAGE RENDERING
  // --------------------------------------------------

  function showMessage(text, role, attachmentPath) {
    const wrapper = document.createElement("div");

    wrapper.className =
      "sge-chat-message " +
      (role === "admin" ? "theirs" : "mine");

    if (text) {
      const bubble = document.createElement("div");

      bubble.className = "sge-chat-bubble";
      bubble.textContent = text;

      wrapper.appendChild(bubble);
    }

    if (attachmentPath) {
      const attachmentBox = document.createElement("div");

      attachmentBox.style.cssText =
        "margin-top:7px;padding:8px;background:#14263b;border-radius:9px;";

      const loading = document.createElement("div");

      loading.textContent = "Loading attachment...";
      loading.style.cssText = "font-size:12px;color:#d8bd7d;";

      attachmentBox.appendChild(loading);
      wrapper.appendChild(attachmentBox);

      client.storage
        .from(BUCKET)
        .createSignedUrl(attachmentPath, 300)
        .then(({ data, error }) => {
          attachmentBox.replaceChildren();

          if (error || !data?.signedUrl) {
            attachmentBox.textContent =
              "Attachment is currently unavailable.";
            return;
          }

          const url = data.signedUrl;
          const filename =
            attachmentPath.split("/").pop() || "Attachment";

          const isImage = /\.(jpe?g|png|webp)$/i.test(filename);

          if (isImage) {
            const previewLink = document.createElement("a");

            previewLink.href = url;
            previewLink.target = "_blank";
            previewLink.rel = "noopener noreferrer";
            previewLink.style.cssText = "display:inline-block;";

            const image = document.createElement("img");

            image.src = url;
            image.alt = "Customer support attachment";
            image.loading = "lazy";

            image.style.cssText =
              "display:block;max-width:260px;max-height:220px;" +
              "width:auto;height:auto;object-fit:contain;" +
              "border-radius:7px;cursor:pointer;";

            previewLink.appendChild(image);
            attachmentBox.appendChild(previewLink);
          } else {
            const link = document.createElement("a");

            link.href = url;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = "Open " + filename;

            link.style.cssText =
              "color:#e5c878;font-size:12px;overflow-wrap:anywhere;";

            attachmentBox.appendChild(link);
          }
        })
        .catch(error => {
          attachmentBox.textContent =
            "Attachment could not be loaded.";

          console.error(
            "SDE Support attachment error:",
            error
          );
        });
    }

    messagesBox.appendChild(wrapper);
  }

  // --------------------------------------------------
  // POLLING
  // --------------------------------------------------

  function stopPolling() {
    if (pollHandle) {
      window.clearInterval(pollHandle);
      pollHandle = null;
    }
  }

  function startPolling() {
    stopPolling();

    pollHandle = window.setInterval(() => {
      if (
        !panel.hidden &&
        currentUser &&
        supportEnabled &&
        !sending
      ) {
        // Discover new tickets as well as new messages.
        refreshLatestTicket().catch(error => {
          console.error(
            "SDE Support polling error:",
            error
          );

          status(
            "Unable to refresh support messages. Retrying automatically.",
            true
          );
        });
      }
    }, 5000);
  }

  // --------------------------------------------------
  // LOAD MESSAGES
  // --------------------------------------------------

  async function loadMessages() {
    if (!currentUser || !activeTicket) {
      renderedTicketId = null;
      renderedMessageIds.clear();

      if (!messagesBox.querySelector(".sge-chat-welcome")) {
        showWelcome(
          "Welcome to SDE Core Support. Send us a message to start a conversation."
        );
      }

      setClosed(false);
      return;
    }

    // Avoid overlapping message queries.
    if (messageLoadInProgress) {
      pendingMessageReload = true;
      return;
    }

    messageLoadInProgress = true;

    const ticket = activeTicket;
    const version = sessionVersion;

    try {
      const { data, error } = await client
        .from("support_messages")
        .select(
          "id,message,sender_role,created_at,attachment_path"
        )
        .eq("ticket_id", ticket.id)
        .order("created_at", { ascending: true });

      if (error) throw error;

      // Ignore results from an old login session or ticket.
      if (
        version !== sessionVersion ||
        !currentUser ||
        !activeTicket ||
        activeTicket.id !== ticket.id
      ) {
        return;
      }

      // Mark admin replies as Seen while the chat is open.
      if (!panel.hidden) {
        const { error: seenError } = await client.rpc(
          "sde_mark_customer_support_messages_seen",
          {
            p_ticket_id: ticket.id
          }
        );

        if (seenError) {
          console.warn(
            "Could not update support message read status:",
            seenError
          );
        }
      }

      const ticketChanged =
        renderedTicketId !== ticket.id;

      if (ticketChanged) {
        messagesBox.replaceChildren();
        renderedMessageIds.clear();
        renderedTicketId = ticket.id;
      }

      const wasAtBottom =
        ticketChanged ||
        messagesBox.scrollHeight -
          messagesBox.scrollTop -
          messagesBox.clientHeight < 80;

      if (!data || data.length === 0) {
        if (!messagesBox.querySelector(".sge-chat-welcome")) {
          showWelcome(
            "Welcome to SDE Core Support. Send us a message and our team will reply here."
          );
        }
      } else {
        const welcome =
          messagesBox.querySelector(".sge-chat-welcome");

        if (welcome) welcome.remove();

        let addedNewMessage = false;

        data.forEach(item => {
          const messageKey = item.id || (
            item.created_at +
            "|" +
            item.sender_role +
            "|" +
            item.message
          );

          if (renderedMessageIds.has(messageKey)) {
            return;
          }

          renderedMessageIds.add(messageKey);

          showMessage(
            item.message,
            item.sender_role,
            item.attachment_path
          );

          addedNewMessage = true;
        });

        if (addedNewMessage && wasAtBottom) {
          messagesBox.scrollTop =
            messagesBox.scrollHeight;
        }
      }

      setClosed(
        ["closed", "resolved"].includes(ticket.status)
      );

      status("");
    } finally {
      messageLoadInProgress = false;

      if (pendingMessageReload) {
        pendingMessageReload = false;

        if (
          currentUser &&
          activeTicket &&
          !sending
        ) {
          Promise.resolve().then(() => {
            loadMessages().catch(error => {
              console.error(
                "SDE Support queued refresh error:",
                error
              );
            });
          });
        }
      }
    }
  }

  // --------------------------------------------------
  // DISCOVER THE CUSTOMER'S LATEST TICKET
  // --------------------------------------------------

  async function loadLatestTicket() {
    if (!currentUser) {
      activeTicket = null;
      await loadMessages();
      return;
    }

    const userId = currentUser.id;
    const version = sessionVersion;

    const { data, error } = await client
      .from("support_tickets")
      .select(
        "id,subject,status,created_at,last_message_at"
      )
      .eq("user_id", userId)
      .order("created_at", {
        ascending: false
      })
      .limit(1);

    if (error) throw error;

    // Do not let an old session overwrite a new session.
    if (
      version !== sessionVersion ||
      !currentUser ||
      currentUser.id !== userId
    ) {
      return;
    }

    const latestTicket =
      data && data.length ? data[0] : null;

    // Update only after the query succeeds.
    // Never clear the old ticket before receiving a valid result.
    if (
      (activeTicket?.id || null) !==
      (latestTicket?.id || null)
    ) {
      activeTicket = latestTicket;
    } else if (latestTicket) {
      // Keep the current ticket object updated with new status.
      activeTicket = {
        ...activeTicket,
        ...latestTicket
      };
    } else {
      activeTicket = null;
    }

    await loadMessages();
  }

  async function refreshLatestTicket() {
    if (ticketRefreshInProgress || sending) {
      return;
    }

    ticketRefreshInProgress = true;

    try {
      await loadLatestTicket();
    } finally {
      ticketRefreshInProgress = false;
    }
  }

  // --------------------------------------------------
  // SUPPORT ACCESS
  // --------------------------------------------------

  async function checkCustomerSupport() {
    if (!currentUser) {
      supportEnabled = false;
      activeTicket = null;

      widget.hidden = true;

      showWelcome(
        "Please sign in to your SDE Core account before contacting customer support."
      );

      setClosed(true);
      closeChat();

      return;
    }

    // Every authenticated customer receives support access.
    supportEnabled = true;
    widget.hidden = false;

    setClosed(false);

    if (heading) {
      heading.textContent = "Customer Support";
    }

    // Optional custom heading. It does not control access.
    try {
      const { data, error } = await client
        .from("support_customer_settings")
        .select("display_heading")
        .eq("user_id", currentUser.id)
        .maybeSingle();

      if (error) {
        console.warn(
          "SDE Support heading could not be loaded:",
          error.message
        );
      } else if (
        heading &&
        data?.display_heading?.trim()
      ) {
        heading.textContent =
          data.display_heading.trim();
      }
    } catch (error) {
      console.warn(
        "SDE Support heading lookup failed:",
        error
      );
    }

    // Discover existing or admin-created tickets.
    await loadLatestTicket();

    if (!panel.hidden) {
      startPolling();
    }
  }

  // --------------------------------------------------
  // ATTACHMENT PREVIEW AND VALIDATION
  // --------------------------------------------------

  function updateFilePreview() {
    const file = fileInput.files?.[0];

    if (!file) {
      filePreview.style.display = "none";
      filePreview.textContent = "";
      return;
    }

    filePreview.style.display = "block";

    filePreview.textContent =
      "Attached: " +
      file.name +
      " (" +
      (file.size / 1024 / 1024).toFixed(2) +
      " MB) ";

    const remove = document.createElement("button");

    remove.type = "button";
    remove.textContent = "Remove";

    remove.style.cssText =
      "margin-left:10px;border:0;background:transparent;" +
      "color:#ffaaaa;cursor:pointer;";

    remove.addEventListener("click", () => {
      fileInput.value = "";
      updateFilePreview();
    });

    filePreview.appendChild(remove);
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files?.[0];

    if (!file) {
      updateFilePreview();
      return;
    }

    if (!ALLOWED_TYPES.includes(file.type)) {
      fileInput.value = "";
      updateFilePreview();

      status(
        "Choose a JPG, PNG, WEBP, or PDF file.",
        true
      );

      return;
    }

    if (file.size > MAX_FILE_SIZE) {
      fileInput.value = "";
      updateFilePreview();

      status(
        "The maximum attachment size is 10 MB.",
        true
      );

      return;
    }

    status("");
    updateFilePreview();
  });

  // --------------------------------------------------
  // SEND CUSTOMER MESSAGE
  // --------------------------------------------------

  async function sendMessage() {
    if (sending) return;

    if (!currentUser) {
      status(
        "Please sign in to contact customer support.",
        true
      );

      return;
    }

    if (!supportEnabled) {
      status(
        "Please wait while customer support is loading.",
        true
      );

      return;
    }

    const message = input.value.trim();
    const file = fileInput.files?.[0] || null;

    if (!message && !file) {
      status(
        "Write a message or attach a file first.",
        true
      );

      return;
    }

    if (message.length > 4000) {
      status(
        "Messages must be 4000 characters or fewer.",
        true
      );

      return;
    }

    if (
      file &&
      (
        !ALLOWED_TYPES.includes(file.type) ||
        file.size > MAX_FILE_SIZE
      )
    ) {
      status(
        "Choose a JPG, PNG, WEBP, or PDF file up to 10 MB.",
        true
      );

      return;
    }

    sending = true;
    setClosed(
      Boolean(
        activeTicket &&
        ["closed", "resolved"].includes(activeTicket.status)
      )
    );

    status("Sending...");

    let uploadedPath = null;

    try {
      // Refresh ticket information before sending.
      if (!activeTicket) {
        await loadLatestTicket();
      }

      // Create a ticket if none exists or the previous one is closed.
      if (
        !activeTicket ||
        ["closed", "resolved"].includes(activeTicket.status)
      ) {
        const { data: ticket, error: ticketError } =
          await client
            .from("support_tickets")
            .insert({
              user_id: currentUser.id,
              subject: "Homepage Support",
              status: "open"
            })
            .select(
              "id,subject,status,created_at,last_message_at"
            )
            .single();

        if (ticketError) throw ticketError;

        activeTicket = ticket;
      }

      const ticketId = activeTicket.id;

      // Upload optional attachment.
      if (file) {
        const safeName = file.name
          .replace(/[^a-zA-Z0-9._-]/g, "_")
          .slice(-100);

        uploadedPath =
          ticketId +
          "/" +
          crypto.randomUUID() +
          "-" +
          safeName;

        const { error: uploadError } =
          await client.storage
            .from(BUCKET)
            .upload(uploadedPath, file, {
              contentType: file.type,
              upsert: false
            });

        if (uploadError) throw uploadError;
      }

      const messageText =
        message ||
        (file ? "Attachment: " + file.name : "");

      const { error: messageError } =
        await client
          .from("support_messages")
          .insert({
            ticket_id: ticketId,
            sender_id: currentUser.id,
            sender_role: "customer",
            message: messageText,
            attachment_path: uploadedPath
          });

      if (messageError) {
        if (uploadedPath) {
          await client.storage
            .from(BUCKET)
            .remove([uploadedPath]);
        }

        throw messageError;
      }

      input.value = "";
      fileInput.value = "";

      updateFilePreview();

      // Reload the saved conversation.
      await loadMessages();

      status("");
      input.focus();
    } catch (error) {
      console.error(
        "SDE Support send error:",
        error
      );

      status(
        error.message ||
        "Your message could not be sent. Please try again.",
        true
      );
    } finally {
      sending = false;

      setClosed(
        Boolean(
          activeTicket &&
          ["closed", "resolved"].includes(activeTicket.status)
        )
      );
    }
  }

  // --------------------------------------------------
  // OPEN AND CLOSE CHAT
  // --------------------------------------------------

  function openChat() {
    panel.hidden = false;

    toggle.setAttribute(
      "aria-expanded",
      "true"
    );

    if (!currentUser) {
      showWelcome(
        "Please sign in to your SDE Core account to use customer support."
      );

      setClosed(true);
      return;
    }

    if (supportEnabled) {
      refreshLatestTicket().catch(error => {
        console.error(
          "SDE Support open error:",
          error
        );

        status(error.message, true);
      });

      startPolling();
    }

    input.focus();
  }

  function closeChat() {
    panel.hidden = true;

    toggle.setAttribute(
      "aria-expanded",
      "false"
    );

    stopPolling();
  }

  // --------------------------------------------------
  // EVENT LISTENERS
  // --------------------------------------------------

  toggle.addEventListener("click", event => {
    if (
      toggle.tagName === "A" &&
      toggle.getAttribute("href")
    ) {
      return;
    }

    event.preventDefault();

    if (panel.hidden) {
      openChat();
    } else {
      closeChat();
    }
  });

  if (closeButton) {
    closeButton.addEventListener(
      "click",
      closeChat
    );
  }

  sendButton.addEventListener(
    "click",
    sendMessage
  );

  input.addEventListener("keydown", event => {
    if (
      event.key === "Enter" &&
      !event.shiftKey
    ) {
      event.preventDefault();
      sendMessage();
    }
  });

  // --------------------------------------------------
  // LOGIN AND LOGOUT SESSION REFRESH
  // --------------------------------------------------

  async function refreshForSession(session) {
    sessionVersion++;

    const version = sessionVersion;

    currentUser = session?.user || null;

    activeTicket = null;
    supportEnabled = false;

    ticketRefreshInProgress = false;
    messageLoadInProgress = false;
    pendingMessageReload = false;

    renderedTicketId = null;
    renderedMessageIds.clear();

    sending = false;

    stopPolling();

    if (!currentUser) {
      widget.hidden = true;

      showWelcome(
        "Please sign in to your SDE Core account to use customer support."
      );

      setClosed(true);
      closeChat();

      return;
    }

    widget.hidden = false;

    setClosed(false);

    try {
      await checkCustomerSupport();

      if (version !== sessionVersion) return;
    } catch (error) {
      if (version !== sessionVersion) return;

      console.error(
        "SDE Support load error:",
        error
      );

      widget.hidden = false;

      status(
        "Support could not be loaded: " +
        error.message,
        true
      );
    }
  }

  // Get the current authenticated session.
  client.auth.getSession().then(({ data, error }) => {
    if (error) {
      console.error(
        "SDE Support session error:",
        error.message
      );

      return;
    }

    refreshForSession(data.session);
  });

  // Automatically refresh support after login/logout.
  client.auth.onAuthStateChange(
    (_event, session) => {
      window.setTimeout(() => {
        refreshForSession(session);
      }, 0);
    }
  );

  showWelcome(
    "Please sign in to your SDE Core account to use customer support."
  );

})();
