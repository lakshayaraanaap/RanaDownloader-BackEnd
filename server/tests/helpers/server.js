const mongoose = require("mongoose");
const app = require("../../app");

async function startTestServer(port = 0) {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  const server = await new Promise((resolve, reject) => {
    const srv = app.listen(port, () => resolve(srv));
    srv.once("error", reject);
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function stopTestServer(server) {
  await new Promise((resolve) => server.close(resolve));
  try {
    await mongoose.connection.dropDatabase();
  } catch {}
  await mongoose.disconnect().catch(() => {});
}

module.exports = { startTestServer, stopTestServer };