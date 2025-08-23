// This file represents a new serverless function that acts as a secure proxy to the Google Gemini API.
// It centralizes all AI logic on the server, ensuring the API key is never exposed to the browser.
import { GoogleGenAI } from '@google/genai';

export const config = {
  runtime: 'edge',
};

/**
 * Handles incoming POST requests to the /api/generate-content endpoint.
 * @param {Request} request The incoming request object from the browser.
 * @returns {Promise<Response>} A response object to send back to the browser.
 */
export default async function handler(request: Request): Promise<Response> {
  // Extract request ID from header or generate a new one for traceability.
  const requestId = request.headers.get('x-request-id') || `gen-${Date.now().toString(36)}`;
  console.log(`[${requestId}] [generate-content] Function invoked.`);

  if (request.method !== 'POST') {
    console.warn(`[${requestId}] [generate-content] Received a ${request.method} request, but only POST is allowed.`);
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  
  console.log(`[${requestId}] [generate-content] Reading API_KEY from environment variables...`);
  const apiKey = process.env.API_KEY;

  if (!apiKey || apiKey.trim() === '') {
    console.error(`[${requestId}] [generate-content] FATAL: process.env.API_KEY is NOT FOUND or is empty.`);
    console.log(`[${requestId}] [generate-content] Diagnostics: typeof process.env.API_KEY is '${typeof apiKey}'`);
    // This error message is specifically crafted to be caught by the frontend.
    return new Response(JSON.stringify({ error: 'Server configuration error: API key is not configured.' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  
  // Use a shortened key for logging to confirm it's present without exposing it.
  const shortApiKey = `${apiKey.substring(0, 4)}...${apiKey.substring(apiKey.length - 4)}`;
  console.log(`[${requestId}] [generate-content] API_KEY found successfully. Key: ${shortApiKey}`);

  try {
    console.log(`[${requestId}] [generate-content] Parsing request body...`);
    const body = await request.json();
    const { model, contents, config } = body;
    console.log(`[${requestId}] [generate-content] Request body parsed. Model: ${model}`);

    if (!model || !contents) {
      console.error(`[${requestId}] [generate-content] Validation Error: Missing model or contents in request body.`);
      return new Response(JSON.stringify({ error: 'Missing required parameters: model and contents.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    
    console.log(`[${requestId}] [generate-content] Initializing GoogleGenAI on the server...`);
    const ai = new GoogleGenAI({ apiKey });

    console.log(`[${requestId}] [generate-content] Making streaming call to Gemini with model: ${model}...`);
    const streamResult = await ai.models.generateContentStream({
      model,
      contents,
      config,
    });

    // Create a new ReadableStream to pipe the Gemini response through.
    const readableStream = new ReadableStream({
      async start(controller) {
        console.log(`[${requestId}] [generate-content] Stream started. Reading from Gemini...`);
        const encoder = new TextEncoder();
        for await (const chunk of streamResult) {
          const text = chunk.text;
          if (text) {
             controller.enqueue(encoder.encode(text));
          }
        }
        controller.close();
        console.log(`[${requestId}] [generate-content] Stream finished.`);
      },
      cancel(reason) {
        console.log(`[${requestId}] [generate-content] Stream cancelled. Reason:`, reason);
      }
    });

    // Return the stream directly to the client.
    return new Response(readableStream, {
      status: 200,
      // The final result will be a JSON string, but we send it as plain text chunks.
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });

  } catch (error) {
    console.error(`[${requestId}] [generate-content] An error occurred during execution:`, error);
    let errorMessage = 'An internal server error occurred while contacting the AI service.';
    if (error instanceof Error) {
        errorMessage = error.message;
    }
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
