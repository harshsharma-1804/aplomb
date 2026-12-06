import type { AgentDeployment } from "../../api/agents";
import type { EmailContent } from "../../api/creatives";

// A blank email to start from: one heading, a paragraph and a {{ name }} placeholder to show how values go in.
export const starterEmail: EmailContent = {
  subject: "Hello from {{ app_name }}",
  html: `<div class="email">
  <h1>Hi {{ name }},</h1>
  <p>Write your message here. Placeholders like {{ app_name }} are filled in when the email is rendered.</p>
  <p class="sign">— The {{ app_name }} team</p>
</div>`,
  css: `body { margin: 0; background: #f4f5f7; font-family: -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #1f2430; }
.email { max-width: 560px; margin: 32px auto; padding: 32px; background: #ffffff; border-radius: 12px; }
h1 { margin: 0 0 16px; font-size: 22px; }
p { margin: 0 0 14px; font-size: 15px; line-height: 1.6; }
.sign { color: #667085; }`,
  text: "",
};

// The deployment the widget preview pretends to be, for designs that aren't on a deployment yet.
export const sampleDeployment = {
  id: "preview", name: "Assistant", active: true, origins: [], access: "public", auth_app_id: null, login_url: null,
  chat: true, voice: true, welcome: "Hi! How can I help you today?", color: "#4f46e5", placement: "right",
  widget_title: "Assistant", widget_subtitle: "AI assistant", widget_expand: true,
  verifier_endpoint_id: null, challenge_endpoint_id: null,
} satisfies AgentDeployment as AgentDeployment;
