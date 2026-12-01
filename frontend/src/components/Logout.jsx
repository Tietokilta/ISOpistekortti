import React from "react";
import { useState } from "react";
import logoutService from "../services/logout.js";
import passwordService from "../services/password.js";

export function Logout({ setLogin }) {
  const [showInput, setShowInput] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");

  const handleLogout = async () => {
    await logoutService.logoutPost();
    // console.log('User logged out');
    setLogin(true);
  };

  const handleSavePassword = async () => {
    setError("");
    await passwordService
      .changePassword(newPassword)
      .then((result) => {
        if (result.status === 200) {
          // assuming tasks are in result.data
          setLogin(true);
          // console.log("success")
        } else if (result.status === 422) {
          console.warn("Unexpected status:", result.status);
        }
      })
      .catch((error) => {
        //console.log(error.response.data.details)
        setError(error.response.data.details);
      });

    setShowInput(false);
    setNewPassword("");
  };

  return (
    <div className="right-4 flex flex-col space-y-4">
      <button
        onClick={handleLogout}
        className="rounded bg-red-500 px-4 py-2 text-white hover:bg-red-600"
      >
        Logout
      </button>
      <div className="flex w-64 flex-col gap-2">
        {!showInput ? (
          <button
            onClick={() => setShowInput(true)}
            className="rounded bg-red-500 px-4 py-2 text-white hover:bg-red-600"
          >
            Change password
          </button>
        ) : (
          <>
            <input
              type="password"
              placeholder="Enter new password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded border bg-white px-3 py-2 shadow-md"
            />
            {error && <p className="mt-1 text-sm text-red-500">{error}</p>}
            <div className="flex gap-2">
              <button
                onClick={handleSavePassword}
                className="rounded bg-green-500 px-4 py-2 text-white hover:bg-green-600"
              >
                Save
              </button>
              <button
                onClick={() => setShowInput(false)}
                className="rounded bg-gray-300 px-4 py-2 text-black hover:bg-gray-400"
              >
                Cancel
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
