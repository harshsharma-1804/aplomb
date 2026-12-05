// Adds the Aplomb agent widget to a test page, exactly as a customer's website would:
//   <script async src="<gateway>/__ai/agents/widget.js" data-deployment="ad_…"></script>
// The deployment comes from ?deployment=… in the page address, else from config.js for the page's business.
(function () {
  const config = window.DEMO_CONFIG || { gateway: "", deployments: {} };
  const params = new URLSearchParams(location.search);

  window.demoWidget = function (business, options) {
    const gateway = (params.get("gateway") || config.gateway || "").replace(/\/+$/, "");
    const deployment = params.get("deployment") || (business && config.deployments[business]) || "";
    const result = { gateway, deployment, src: gateway + "/__ai/agents/widget.js" };
    if (!gateway || !deployment) return result;
    const script = document.createElement("script");
    script.async = true;
    script.src = result.src;
    script.dataset.deployment = deployment;
    if (options && options.container) script.dataset.container = options.container;
    document.body.appendChild(script);
    return result;
  };
})();
