// THIS FILE IS DEPRECATED AND SHOULD BE DELETED.
// The application now uses the /api/generate-content proxy for all AI calls.
// Keeping this file may cause confusion or security risks if misconfigured.

/**
 * Handles incoming requests to the DEPRECATED /api/config endpoint.
 * @param {Request} request The incoming request object from the browser.
 * @returns {Promise<Response>} A response object to send back to the browser.
 */
export default async function handler(request: Request): Promise<Response> {
    console.error("--- DEPRECATED /api/config CALLED ---. This file should be deleted from your project.");
    return new Response(JSON.stringify({ error: 'This API endpoint is deprecated and should not be used.' }), {
        status: 410, // 410 Gone
        headers: { 'Content-Type': 'application/json' },
    });
}
