const transcriptEl = document.getElementById("transcript");
const summarizeBtn = document.getElementById("summarizeBtn");
const clearBtn = document.getElementById("clearBtn");
const summaryTextEl = document.getElementById("summaryText");
const actionItemsEl = document.getElementById("actionItems");
const statusEl = document.getElementById("status");

function setStatus(message) {
  statusEl.textContent = message;
}

function setSummary(text) {
  summaryTextEl.textContent = text;
  summaryTextEl.classList.remove("muted");
}

function setActionItems(items) {
  actionItemsEl.innerHTML = "";
  if (!items.length) {
    actionItemsEl.classList.add("muted");
    actionItemsEl.innerHTML = "<li>No clear action items detected.</li>";
    return;
  }

  actionItemsEl.classList.remove("muted");
  items.forEach((item) => {
    const li = document.createElement("li");
    li.textContent = item;
    actionItemsEl.appendChild(li);
  });
}

function localSummary(transcript) {
  const sentences = transcript
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const summary = sentences.slice(0, 4).join(" ");
  const actionItems = sentences
    .filter((line) => /action|todo|follow up|next step|owner|deadline/i.test(line))
    .slice(0, 6);

  return {
    summary: summary || "Unable to generate summary from provided transcript.",
    action_items: actionItems
  };
}

async function summarizeWithApi(transcript) {
  const response = await fetch("/api/summarize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ transcript })
  });

  if (!response.ok) {
    throw new Error(`API responded with ${response.status}`);
  }

  return response.json();
}

async function handleSummarize() {
  const transcript = transcriptEl.value.trim();
  if (!transcript) {
    setStatus("Please add transcript text first.");
    return;
  }

  summarizeBtn.disabled = true;
  setStatus("Generating summary...");

  try {
    const data = await summarizeWithApi(transcript);
    setSummary(data.summary || "No summary returned by API.");
    setActionItems(Array.isArray(data.action_items) ? data.action_items : []);
    setStatus("Summary generated from API.");
  } catch (error) {
    const local = localSummary(transcript);
    setSummary(local.summary);
    setActionItems(local.action_items);
    setStatus("API unavailable. Displaying local fallback summary.");
    console.error(error);
  } finally {
    summarizeBtn.disabled = false;
  }
}

function handleClear() {
  transcriptEl.value = "";
  summaryTextEl.textContent = "Summary will appear here.";
  summaryTextEl.classList.add("muted");
  actionItemsEl.innerHTML = "<li>No action items yet.</li>";
  actionItemsEl.classList.add("muted");
  setStatus("");
}

summarizeBtn.addEventListener("click", handleSummarize);
clearBtn.addEventListener("click", handleClear);
