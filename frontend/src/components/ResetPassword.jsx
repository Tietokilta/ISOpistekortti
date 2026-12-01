import React from "react";
import { useState } from "react";

import adminService from "../services/admin";

export function ResetPassword({ id }) {
  const [showInput, setShowInput] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState("");

  const handleSavePassword = async () => {
    setError("");
    await adminService
      .resetPassword(id, newPassword)
      .then((result) => {
        if (result.status === 200) {
          setShowInput(false);
          setNewPassword("");
        }
        // else if (result.status === 422) {
        //     console.warn('Unexpected status:', result.status);
        // }
      })
      .catch((error) => {
        //console.log(error.response.data.details)
        setError(error.response.data.details);
      });
  };

  return (
    <div className="right-4 flex flex-col space-y-4">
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
